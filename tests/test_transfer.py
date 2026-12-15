import base64
import importlib.util
import tempfile
import unittest
from pathlib import Path

spec=importlib.util.spec_from_file_location('transfer',Path(__file__).resolve().parents[1]/'scripts/transfer.py')
transfer=importlib.util.module_from_spec(spec)
spec.loader.exec_module(transfer)


class TransferTests(unittest.TestCase):
    def test_roundtrip_rejects_tamper_and_unexpected_files(self):
        data=b'Q'*40
        doc={'version':1,'manifest':{'access-key':transfer.PURPOSE,'workbench-deployment/SKILL.md':transfer.SKILL_PURPOSE},'files':{'access-key':base64.b64encode(data).decode(),'workbench-deployment/SKILL.md':base64.b64encode(b'---\nsynthetic').decode()}}
        archive=transfer.encode(doc,'test password 1234')
        self.assertNotIn(data,archive)
        self.assertEqual(transfer.decode(archive,'test password 1234')['access-key'],data)
        for blob,pwd in ((archive,'wrong password'),(archive[:-1]+bytes([archive[-1]^1]),'test password 1234')):
            with self.assertRaises(Exception): transfer.decode(blob,pwd)
        doc['files']['unrelated']=base64.b64encode(b'secret').decode()
        with self.assertRaises(ValueError): transfer.decode(transfer.encode(doc,'test password 1234'),'test password 1234')

    def test_repeat_and_explicit_replacement(self):
        with tempfile.TemporaryDirectory() as root:
            dest=Path(root)/'private'/'access-key'
            self.assertEqual(transfer.protected_write(dest,b'old'),'записан')
            self.assertEqual(dest.stat().st_mode & 0o777,0o600)
            self.assertEqual(transfer.protected_write(dest,b'old'),'совпадает')
            with self.assertRaises(FileExistsError): transfer.protected_write(dest,b'new')
            self.assertEqual(dest.read_bytes(),b'old')
            transfer.protected_write(dest,b'new',replace=True)
            self.assertEqual(dest.read_bytes(),b'new')

    def test_cli_synthetic_create_inspect_import(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            source=root/'source'
            source.mkdir()
            (source/'access-key').write_bytes(b'Q'*40)
            archive=root/'bundle.wbx'
            state=root/'state'
            config=root/'config'
            def run(args):
                with patch('sys.argv', ['transfer.py',*args]), patch.object(transfer,'password',return_value='synthetic password 123'):
                    return transfer.main()
            self.assertEqual(run(['create',str(archive),'--state',str(source)]),0)
            self.assertNotIn(b'Q'*40,archive.read_bytes())
            self.assertEqual(run(['inspect',str(archive)]),0)
            args=['import',str(archive),'--state',str(state),'--config',str(config)]
            self.assertEqual(run(args),0)
            self.assertEqual(run(args),0)
            self.assertEqual((state/'access-key').read_bytes(),b'Q'*40)
            self.assertEqual((config/'skills/workbench-deployment/SKILL.md').read_bytes(),transfer.SKILL.read_bytes())
            (state/'access-key').write_bytes(b'R'*40)
            self.assertEqual(run(args),1)
            self.assertEqual(run(args+['--replace']),0)

    def test_gpg_recipient_roundtrip(self):
        import os
        import subprocess
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as root:
            home=Path(root)/'gpg'
            home.mkdir(mode=0o700)
            env=dict(os.environ,GNUPGHOME=str(home))
            subprocess.run(['gpg','--batch','--pinentry-mode','loopback','--passphrase','','--quick-generate-key','Synthetic Test <fixture@example.invalid>','default','default','1d'],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
            pub=Path(root)/'owner.pub'
            pub.write_bytes(subprocess.check_output(['gpg','--armor','--export','fixture@example.invalid'],env=env,stderr=subprocess.DEVNULL))
            doc={'version':1,'manifest':{'access-key':transfer.PURPOSE,'workbench-deployment/SKILL.md':transfer.SKILL_PURPOSE},'files':{'access-key':base64.b64encode(b'Q'*40).decode(),'workbench-deployment/SKILL.md':base64.b64encode(b'---\nsynthetic').decode()}}
            encrypted=transfer.gpg_encrypt(doc,pub)
            self.assertNotIn(b'Q'*40,encrypted)
            with patch.dict(os.environ,{'GNUPGHOME':str(home)}):
                self.assertEqual(transfer.gpg_decrypt(encrypted)['access-key'],b'Q'*40)
