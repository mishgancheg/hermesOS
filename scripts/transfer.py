#!/usr/bin/env python3
"""Encrypted Workbench client access bundle. Passphrase is read from the terminal."""
import argparse
import base64
import getpass
import json
import os
import secrets
import sys
import subprocess
import tempfile
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

MAGIC = b'WBX1'
PURPOSE = 'Workbench browser access key; retain locally, never send to another party.'
SKILL_PURPOSE = 'Deployment skill and recovery instructions.'
SKILL = Path(__file__).resolve().parents[1] / '.agents/skills/workbench-deployment/SKILL.md'


def key(password, salt):
    return Scrypt(salt=salt, length=32, n=2**15, r=8, p=1).derive(password.encode())


def encode(data, password):
    salt, nonce = secrets.token_bytes(16), secrets.token_bytes(12)
    payload = json.dumps(data, ensure_ascii=False).encode()
    return MAGIC + salt + nonce + AESGCM(key(password, salt)).encrypt(nonce, payload, MAGIC)


def decode(blob, password):
    if len(blob) > 1024*1024 or len(blob) < 48 or blob[:4] != MAGIC:
        raise ValueError('Некорректный архив')
    plaintext = AESGCM(key(password, blob[4:20])).decrypt(blob[20:32], blob[32:], MAGIC)
    return validate_payload(plaintext)


def validate_payload(plaintext):
    doc = json.loads(plaintext)
    if set(doc) != {'version','manifest','files'} or doc['version'] != 1:
        raise ValueError('Неподдерживаемый манифест')
    if doc['manifest'] != {'access-key': PURPOSE, 'workbench-deployment/SKILL.md': SKILL_PURPOSE} or set(doc['files']) != set(doc['manifest']):
        raise ValueError('Неожиданный состав архива')
    content=base64.b64decode(doc['files']['access-key'], validate=True)
    if not 24 <= len(content.strip()) <= 128 or any(c not in b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-=\n' for c in content):
        raise ValueError('Некорректный ключ доступа')
    skill=base64.b64decode(doc['files']['workbench-deployment/SKILL.md'], validate=True)
    if not skill.startswith((b'---\n', b'---\r\n')) or len(skill) > 32768:
        raise ValueError('Некорректный навык')
    return {'access-key': content, 'workbench-deployment/SKILL.md': skill}



def gpg_encrypt(doc, public_key):
    """Encrypt to precisely one owner public key in an ephemeral keyring."""
    with tempfile.TemporaryDirectory(prefix='workbench-gpg-') as home:
        common=['gpg','--homedir',home,'--batch','--no-tty']
        imported=subprocess.run(common+['--import',str(public_key)],capture_output=True)
        if imported.returncode:
            raise ValueError('Не удалось импортировать публичный ключ')
        listing=subprocess.run(common+['--with-colons','--list-keys'],capture_output=True,check=True,text=True)
        lines=listing.stdout.splitlines()
        fingerprints=[line.split(':')[9] for i,line in enumerate(lines) if line.startswith('fpr:') and i and lines[i-1].startswith('pub:')]
        if len(fingerprints)!=1:
            raise ValueError('Нужен ровно один публичный ключ владельца')
        result=subprocess.run(common+['--trust-model','always','--recipient',fingerprints[0],'--encrypt'],input=json.dumps(doc,ensure_ascii=False).encode(),capture_output=True)
        if result.returncode:
            raise ValueError('Публичный ключ не подходит для шифрования')
        return result.stdout


def gpg_decrypt(blob):
    if len(blob)>1024*1024:
        raise ValueError('Архив слишком большой')
    result=subprocess.run(['gpg','--decrypt'],input=blob,capture_output=True)
    if result.returncode:
        raise ValueError('Не удалось расшифровать архив; проверь закрытый ключ и gpg-agent')
    return validate_payload(result.stdout)

def protected_write(path, data, replace=False):
    path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    if path.is_symlink():
        raise ValueError('Символическая ссылка вместо файла')
    if path.exists():
        if path.read_bytes() == data:
            return 'совпадает'
        if not replace:
            raise FileExistsError('Файл уже существует. Для замены укажи --replace')
    tmp=path.parent/('.workbench-import-'+secrets.token_hex(8))
    try:
        fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
        with os.fdopen(fd,'wb') as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp,path)
        os.chmod(path,0o600)
    finally:
        tmp.unlink(missing_ok=True)
    return 'записан'


def password(confirm=False):
    first=getpass.getpass('Пароль архива: ')
    if len(first)<12:
        raise ValueError('Пароль должен содержать минимум 12 символов')
    if confirm and first != getpass.getpass('Повтори пароль архива: '):
        raise ValueError('Пароли не совпадают')
    return first


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    sub=parser.add_subparsers(dest='command',required=True)
    create=sub.add_parser('create')
    create.add_argument('archive',type=Path)
    create.add_argument('--state',type=Path,default=Path.home()/'.local/state/hermes-workbench')
    create.add_argument('--public-key',type=Path,help='Публичный GPG-ключ владельца')
    read=sub.add_parser('inspect')
    read.add_argument('archive',type=Path)
    restore=sub.add_parser('import')
    restore.add_argument('archive',type=Path)
    restore.add_argument('--state',type=Path,default=Path.home()/'.local/state/hermes-workbench-dev')
    restore.add_argument('--config',type=Path,default=Path.home()/'.config/hermes-workbench')
    restore.add_argument('--replace',action='store_true')
    args=parser.parse_args()
    try:
        if args.command=='create':
            target=args.archive.expanduser().absolute()
            project=Path(__file__).resolve().parents[1]
            if target.is_relative_to(project):
                raise ValueError('Архив должен находиться вне репозитория')
            content=(args.state.expanduser()/'access-key').read_bytes()
            doc={'version':1,'manifest':{'access-key':PURPOSE, 'workbench-deployment/SKILL.md':SKILL_PURPOSE},
                 'files':{'access-key':base64.b64encode(content).decode(), 'workbench-deployment/SKILL.md':base64.b64encode(SKILL.read_bytes()).decode()}}
            decode(encode(doc,'synthetic-check-password'), 'synthetic-check-password')
            encrypted=gpg_encrypt(doc,args.public_key.expanduser()) if args.public_key else encode(doc,password(confirm=True))
            print('Архив',protected_write(target,encrypted))
        else:
            blob=args.archive.expanduser().read_bytes()
            data=decode(blob,password()) if blob.startswith(MAGIC) else gpg_decrypt(blob)
            if args.command=='inspect':
                print('Состав и целостность проверены: access-key и навык развёртывания')
            else:
                project=Path(__file__).resolve().parents[1]
                destinations={args.state.expanduser()/'access-key': data['access-key'], args.config.expanduser()/'skills/workbench-deployment/SKILL.md': data['workbench-deployment/SKILL.md']}
                for dest, content in destinations.items():
                    if dest.resolve().is_relative_to(project):
                        raise ValueError('Каталоги импорта должны находиться вне репозитория')
                    if dest.is_symlink():
                        raise ValueError('Символическая ссылка вместо файла')
                    if dest.exists() and dest.read_bytes() != content and not args.replace:
                        raise FileExistsError('Файл уже существует. Для замены укажи --replace')
                for dest, content in destinations.items():
                    print(dest.name, protected_write(dest,content,args.replace))
    except Exception as error:
        print('Ошибка:',str(error) if isinstance(error,(ValueError, FileExistsError)) else type(error).__name__,file=sys.stderr)
        return 1
    return 0


if __name__=='__main__':
    raise SystemExit(main())
