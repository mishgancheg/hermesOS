import asyncio
import tempfile
import time
import unittest
import uuid
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient
from telethon import functions, types, utils

from workbench import api, chat_agents as ca, store


class ChatAgentsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for target in (patch.object(store, 'ROOT', self.root),
                       patch.object(api, 'access_key', return_value='isolated')):
            target.start()
            self.addCleanup(target.stop)
        self.client = TestClient(api.app)
        self.client.cookies.set(api.COOKIE, 'isolated')
        self.data = {'name': 'Test bot', 'prompt': 'test role', 'username': 'test_agent_bot',
                     'bot_id': 123, 'group_id': -456, 'token': '123:' + 'A' * 30}

    def create(self):
        response = self.client.post('/api/chat-agents', json=self.data)
        self.assertEqual(response.status_code, 201)
        return response.json()

    def confirmation(self, row):
        return {'username': '@' + row['username'], 'bot_id': row['bot_id'],
                'group_id': row['group_id'], 'operation_id': uuid.uuid4().hex}

    def test_routes_secret_and_explicit_invite(self):
        with patch.object(ca.chats, 'adapter', side_effect=AssertionError('Live access')) as adapter:
            self.assertEqual(TestClient(api.app).get('/api/chat-agents').status_code, 401)
            row = self.create()
            path = '/api/chat-agents/' + row['id']
            self.assertNotIn(self.data['token'], str(row))
            self.assertEqual((self.root / 'chat-agents' / (row['id'] + '.json')).stat().st_mode & 0o777, 0o600)
            self.assertEqual(self.client.get('/api/chat-agents').status_code, 200)
            self.assertEqual(self.client.post(path + '/activate').status_code, 409)
            self.assertEqual(self.client.post('/api/chat-agents', json=self.data).status_code, 409)
            self.assertEqual(self.client.put(path, json={**self.data, 'token': ''}).status_code, 200)
            confirm = self.confirmation(row)
            self.assertEqual(self.client.post(path + '/invite', json={**confirm, 'group_id': -1}).status_code, 422)
            self.assertEqual(self.client.post(path + '/invite', json=confirm).status_code, 202)
            self.assertEqual(self.client.post(path + '/invite', json=confirm).json()['invitation']['state'], 'queued')
            adapter.assert_not_called()

    def test_group_catalog_is_explicit_and_group_only(self):
        owner = types.User(id=99, bot=False)
        disconnected = []
        class FakeClient:
            async def connect(self): pass
            async def disconnect(self): disconnected.append(True)
            async def is_user_authorized(self): return True
            async def get_me(self): return owner
            async def iter_dialogs(self):
                yield SimpleNamespace(is_group=True, id=-42, title='Selected group')
                yield SimpleNamespace(is_group=False, id=43, title='Private dialog')
        with patch.object(ca.chats, 'adapter', return_value=SimpleNamespace(client=lambda **kw: FakeClient())) as adapter, \
                patch.object(ca.config, 'owner', return_value='99'):
            self.client.get('/api/chat-agents')
            adapter.assert_not_called()
            self.assertEqual(self.client.post('/api/chat-agents/catalog').json(), {'items': [{'id': -42, 'title': 'Selected group'}]})
        self.assertEqual(disconnected, [True])

    def test_ambiguous_invite_and_manual_membership(self):
        row = self.create()
        ident = row['id']
        confirm = self.confirmation(row)
        ca.queue_invite(ident, confirm)
        calls = []

        async def uncertain(row, mark):
            mark()
            calls.append(row['id'])
            raise TimeoutError()

        ca.process_invite(ident, uncertain)
        self.assertEqual(ca.read(ident)['invitation']['state'], 'unknown')
        ca.process_invite(ident, uncertain)
        self.assertEqual(calls, [ident])
        with self.assertRaises(ca.AgentError):
            ca.queue_invite(ident, self.confirmation(row))
        ca.reconcile(ident)

        async def checked(row, mark):
            self.assertTrue(row['invitation']['check_only'])
            return 'member'

        ca.process_invite(ident, checked)
        self.assertEqual(ca.read(ident)['invitation']['state'], 'member')
        self.assertEqual(ca.queue_invite(ident, confirm)['invitation']['state'], 'member')

    def test_telethon_basic_and_megagroup(self):
        stamp = datetime.now(timezone.utc)
        groups = [types.Chat(456, 'Group', types.ChatPhotoEmpty(), 2, stamp, 1),
                  types.Channel(456, 'Mega', types.ChatPhotoEmpty(), stamp, megagroup=True)]
        bot = types.User(id=123, username='test_agent_bot', bot=True)
        owner = types.User(id=99, bot=False)
        from telethon.errors import UserNotParticipantError

        for group in groups:
            with self.subTest(group=type(group).__name__):
                effects = []
                marks = []
                class FakeClient:
                    async def connect(self): pass
                    async def disconnect(self): pass
                    async def is_user_authorized(self): return True
                    async def get_me(self): return owner
                    async def get_entity(self, value): return group if value == utils.get_peer_id(group) else bot
                    async def get_permissions(self, *_): return SimpleNamespace(is_creator=True, invite_users=True, has_default_permissions=False)
                    async def get_participants(self, *_): return [bot] if effects else []
                    async def __call__(self, request):
                        if isinstance(request, functions.channels.GetParticipantRequest):
                            if not effects:
                                raise UserNotParticipantError(request)
                            return object()
                        effects.append(request)
                        return SimpleNamespace(missing_invitees=[])
                with patch.object(ca.chats, 'adapter', return_value=SimpleNamespace(client=lambda **kw: FakeClient())), \
                        patch.object(ca.config, 'owner', return_value='99'):
                    result = asyncio.run(ca.invite_telegram({**self.data, 'group_id': utils.get_peer_id(group),
                                                            'invitation': {}}, lambda: marks.append(True)))
                self.assertEqual(result, 'member')
                self.assertEqual(marks, [True])
                self.assertEqual(len(effects), 1)
                if isinstance(group, types.Chat):
                    self.assertIsInstance(effects[0], functions.messages.AddChatUserRequest)
                    self.assertEqual(effects[0].chat_id, group.id)
                    self.assertEqual(effects[0].fwd_limit, 0)
                else:
                    self.assertIsInstance(effects[0], functions.channels.InviteToChannelRequest)

    def test_reply_eligibility_generation_and_no_replay(self):
        row = self.create()
        ident = row['id']
        stored = ca.read(ident)
        stored['invitation'] = {'state': 'member'}
        stored['senders'] = [99]
        ca.write(stored)
        ca.activate(ident, True)
        def message(update_id, **overrides):
            return {'update_id': update_id, 'message': {'message_id': update_id, 'date': int(time.time()),
                    'chat': {'type': 'group', 'id': -456}, 'from': {'id': 99},
                    'text': '@test_agent_bot question', **overrides}}
        updates = [message(1, text='unmentioned'), message(2, **{'from': {'id': 98}}),
                   message(3, chat={'type': 'group', 'id': -457}), message(4)]
        sent = []
        def call(token, method, data):
            self.assertEqual(token, self.data['token'])
            if method == 'getMe': return {'id': 123, 'username': 'test_agent_bot'}
            if method == 'getUpdates': return updates
            sent.append(data)
            raise ca.AgentError('BOT_UNAVAILABLE')
        model_calls = []
        def infer(app, step, system, data, **kwargs):
            model_calls.append((app, step, data))
            return {'reply': 'hello'}
        ca.process_bot(ident, call, infer)
        ca.process_bot(ident, call, infer)
        self.assertEqual(len(sent), 1)
        self.assertEqual(model_calls, [('chat_agents', 'reply', {'role': 'test role', 'message': '@test_agent_bot question'})])
        self.assertEqual(sent[0]['chat_id'], -456)
        self.assertEqual(ca.read(ident)['last_reply']['state'], 'unconfirmed')
        updates[:] = [message(5)]
        def changed(*args, **kwargs):
            ca.activate(ident, False)
            ca.activate(ident, True)
            return {'reply': 'do not send stale generation'}
        ca.process_bot(ident, call, changed)
        self.assertEqual(len(sent), 1)
        updates[:] = [message(6)]
        def forbidden(token, method, data):
            if method == 'sendMessage':
                sent.append(data)
                raise ca.AgentError('BOT_FORBIDDEN')
            return call(token, method, data)
        ca.process_bot(ident, forbidden, infer)
        ca.process_bot(ident, forbidden, infer)
        self.assertEqual(len(sent), 2)
        self.assertEqual(ca.read(ident)['last_reply']['state'], 'failed')
        self.assertEqual(ca.read(ident)['last_reply']['code'], 'BOT_FORBIDDEN')


if __name__ == '__main__':
    unittest.main()
