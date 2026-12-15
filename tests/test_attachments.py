import asyncio
import importlib.util
import io
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image
from telethon.errors import FileReferenceExpiredError

import os
os.environ.setdefault("WORKBENCH_OWNER_TELEGRAM_ID", "123456789")

from workbench import attachments, dm, dm_media


class AttachmentTest(unittest.TestCase):
    def test_download_uses_underlying_attachment_from_preview(self):
        class Client:
            async def iter_download(self,media,*,request_size):
                self.media=media
                yield b"test attachment"

        for field,filename,mime in (("photo","image.jpg","image/jpeg"),
                                    ("document","document.txt","text/plain")):
            with self.subTest(field=field):
                client=Client()
                underlying=object()
                preview=SimpleNamespace(media=object(),file=SimpleNamespace(name=filename,mime_type=mime),
                                        **{field:underlying})
                self.assertEqual(asyncio.run(attachments.download(client,preview)),(b"test attachment",filename,mime))
                self.assertIs(client.media,underlying)

    def test_expired_attachment_reference_skips_incomplete_download(self):
        class Client:
            async def iter_download(self,media,*,request_size):
                yield b"partial download"
                raise FileReferenceExpiredError(request=None)

        preview=SimpleNamespace(media=object(),photo=object(),
                                file=SimpleNamespace(name="image.jpg",mime_type="image/jpeg"))
        self.assertIsNone(asyncio.run(attachments.download(Client(),preview)))

    def test_limit_applies_before_decoder(self):
        with patch.object(attachments,"LIMIT",5):
            with self.assertRaisesRegex(attachments.AttachmentError,"10 МБ"):
                attachments.parts(b"123456","test.txt")

    def test_image_yields_normalized_visual_input(self):
        file=io.BytesIO()
        Image.new("RGB",(200,100),"green").save(file,format="PNG")
        text,images=attachments.parts(file.getvalue(),"test.png")
        self.assertEqual(text,"")
        self.assertTrue(images[0].startswith("data:image/jpeg;base64,"))

    def test_office_text_is_extracted_without_opening_macros(self):
        doc=io.BytesIO()
        with zipfile.ZipFile(doc,"w") as archive:
            archive.writestr("word/document.xml",'<w:document xmlns:w="urn:test"><w:t>Приёмка 18 декабря</w:t></w:document>')
        text,images=attachments.parts(doc.getvalue(),"test.docx")
        self.assertEqual(text,"Приёмка 18 декабря")
        self.assertFalse(images)

    def test_dm_handoff_is_owner_only_and_does_not_infer_paths_from_caption(self):
        target=Path(__file__).resolve().parents[1]/"integrations/hermes/__init__.py"
        spec=importlib.util.spec_from_file_location("workbench_attachment_plugin_test",target)
        plugin=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(plugin)
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/"test.txt"
            path.write_text("test")
            source=SimpleNamespace(platform="telegram",chat_type="group",chat_id=dm.OWNER,user_id=dm.OWNER)
            event=SimpleNamespace(source=source,message_id="media-test",media_urls=[str(path)],
                                  media_filenames=["test.txt"],media_types=["text/plain"])
            with patch.object(dm_media,"CACHE_DIRS",(Path(root),)), \
                 patch.object(dm_media.models,"config",return_value={"dm_enabled":True}), \
                 patch.object(dm_media,"start",return_value="queued") as start:
                dm_media.capture(event)
                self.assertEqual(dm_media.take(event.message_id),[])
                source.chat_type="dm"
                dm_media.capture(event)
                reply=asyncio.run(plugin.dm_admission("telegram",vars(source),"analyze",message_id=event.message_id))
                self.assertEqual(reply["reply"],"queued")
                self.assertEqual(start.call_args.args[0][0][0],path)
                self.assertEqual(dm_media.take(event.message_id),[])
