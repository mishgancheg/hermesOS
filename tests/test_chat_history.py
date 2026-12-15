import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from workbench import chats, store


class ChatBackfillTest(unittest.TestCase):
    def setUp(self):
        state = tempfile.TemporaryDirectory()
        self.addCleanup(state.cleanup)
        patcher = patch.object(store,"ROOT",Path(state.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        self.alpha, self.beta = -1000021, -1000022
        with chats.database() as conn:
            conn.execute("INSERT INTO settings VALUES ('chats',?)",
                         (json.dumps({"selected":[self.alpha,self.beta],"enabled":False}),))
            conn.execute("INSERT INTO chat_cursors VALUES (?,?)",(self.alpha,500))

    def test_one_click_advances_backwards_with_independent_depth_and_no_delivery(self):
        with chats.database() as conn:
            chats.set_history_settings(conn,15,{str(self.alpha):3})
            conn.execute("INSERT INTO chat_history_frontiers VALUES (?,?,?,0)",
                         (self.alpha,480,"2026-12-10T12:00:00+00:00"))
        first = [
            {"id":477,"at":"2026-12-08T10:00:00+00:00","text":"Earlier"},
            {"id":479,"at":"2026-12-09T10:00:00+00:00","text":"Later"},
        ]
        second = [{"id":475,"at":"2026-12-07T10:00:00+00:00","text":"Older"}]
        pulls = [{self.alpha:("Alpha",None,477,first,False)},
                 {self.alpha:("Alpha",None,475,second,True)}]
        digest = {"summary":"Синтетическая сводка","important":[],"importance":0}
        with patch.object(chats,"fetch_history",side_effect=pulls) as fetch, \
                patch.object(chats,"summarize",return_value=digest), \
                patch.object(chats.bridge,"send") as network:
            for _ in range(2):
                run = chats.queue_history(self.alpha)
                chats.history(run["id"])
            network.assert_not_called()
            self.assertEqual(fetch.call_args_list[0].args[0],{self.alpha:{"depth":3,"before_id":480}})
            self.assertEqual(fetch.call_args_list[1].args[0],{self.alpha:{"depth":3,"before_id":477}})
        with chats.database() as conn:
            state = chats.history_snapshot(conn)
            self.assertEqual(state["sources"][0]["oldest_at"],"2026-12-07T10:00:00+00:00")
            self.assertTrue(state["sources"][0]["exhausted"])
            self.assertIsNone(state["sources"][1]["oldest_at"])
            self.assertEqual(state["oldest_at"],state["sources"][0]["oldest_at"])
            self.assertEqual(state["last_run"]["status"],"done")
            self.assertEqual(conn.execute("SELECT last_message FROM chat_cursors").fetchone()[0],500)
            self.assertEqual({row[0] for row in conn.execute(
                "SELECT notification_state FROM chat_digests")},{"history"})

    def test_history_does_not_replace_live_summary(self):
        with chats.database() as conn:
            conn.executemany("""INSERT INTO chat_digests
                (chat,title,summary,important,importance,source_count,updated_at,notification_state)
                VALUES (?,?,?,'[]',0,1,'2026-01-01T00:00:00Z',?)""",
                [(self.alpha,"Alpha","Live","below"),(self.alpha,"Alpha","Historical","history")])
            self.assertEqual(chats.snapshot(conn)["items"][0]["summary"],"Live")

    def test_queue_rejects_unselected_and_reuses_outstanding_job(self):
        with self.assertRaises(ValueError):
            chats.queue_history(-1001234)
        one = chats.queue_history(self.alpha)
        duplicate = chats.queue_history(self.beta)
        self.assertTrue(one["created"])
        self.assertEqual(duplicate,{"id":one["id"],"created":False})
