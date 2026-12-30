from __future__ import annotations

from pathlib import Path
from typing import Any

from .config import Settings


class TelethonAdapter:
    """Small, read-focused boundary around Telethon's user API."""

    def __init__(self, settings: Settings):
        self.settings = settings

    def client(self, **options):
        from telethon import TelegramClient

        return TelegramClient(
            str(self.settings.session_path), self.settings.api_id, self.settings.api_hash, **options
        )

    async def connection_status(self) -> dict[str, Any]:
        async with self.client() as client:
            authorized = await client.is_user_authorized()
            result: dict[str, Any] = {"authorized": authorized}
            if authorized:
                me = await client.get_me()
                result["account"] = {
                    "id": me.id,
                    "username": me.username,
                    "display_name": " ".join(filter(None, [me.first_name, me.last_name])),
                }
            return result

    async def list_channels(self) -> list[dict[str, Any]]:
        result = []
        async with self.client() as client:
            async for dialog in client.iter_dialogs():
                entity = dialog.entity
                if dialog.is_channel and not getattr(entity, "megagroup", False):
                    result.append(self._dialog_data(dialog))
        return result

    async def list_folders(self) -> list[dict[str, Any]]:
        from telethon.tl.functions.messages import GetDialogFiltersRequest

        async with self.client() as client:
            response = await client(GetDialogFiltersRequest())
            filters = getattr(response, "filters", response)
            return [self._folder_data(item) for item in filters if hasattr(item, "id")]

    async def folder_channels(self, folder_id: int) -> list[dict[str, Any]]:
        from telethon.tl.functions.messages import GetDialogFiltersRequest
        from telethon.utils import get_peer_id

        async with self.client() as client:
            response = await client(GetDialogFiltersRequest())
            filters = getattr(response, "filters", response)
            folder = next(
                (item for item in filters if getattr(item, "id", None) == folder_id), None
            )
            if folder is None:
                raise ValueError(f"Telegram folder {folder_id} not found")
            include_ids = {get_peer_id(peer) for peer in getattr(folder, "include_peers", [])}
            include_ids |= {get_peer_id(peer) for peer in getattr(folder, "pinned_peers", [])}
            exclude_ids = {get_peer_id(peer) for peer in getattr(folder, "exclude_peers", [])}
            channels = []
            async for dialog in client.iter_dialogs():
                entity = dialog.entity
                if not dialog.is_channel or getattr(entity, "megagroup", False):
                    continue
                marked_id = dialog.id
                explicit = marked_id in include_ids
                rule_match = bool(getattr(folder, "broadcasts", False))
                selected = explicit or rule_match
                if (
                    getattr(folder, "exclude_muted", False)
                    and dialog.dialog.notify_settings.mute_until
                ):
                    selected = False
                if getattr(folder, "exclude_read", False) and dialog.unread_count == 0:
                    selected = False
                if getattr(folder, "exclude_archived", False) and dialog.archived:
                    selected = False
                if marked_id in exclude_ids:
                    selected = False
                if selected:
                    channels.append(self._dialog_data(dialog))
            return channels

    async def unread_posts(
        self,
        channel_ids: set[int],
        *,
        channel_posts_count: int,
        max_chars: int,
        comment_limit: int,
        photo_dir: Path,
    ) -> dict[str, Any]:
        posts: list[dict[str, Any]] = []
        read_boundaries: dict[str, int] = {}
        has_more = False
        async with self.client() as client:
            dialogs = {d.id: d async for d in client.iter_dialogs() if d.id in channel_ids}
            for channel_id in sorted(channel_ids):
                dialog = dialogs.get(channel_id)
                if dialog is None or dialog.unread_count <= 0:
                    continue
                read_max = int(getattr(dialog.dialog, "read_inbox_max_id", 0) or 0)
                channel_posts = 0
                channel_chars = 0
                async for message in client.iter_messages(
                    dialog.input_entity, min_id=read_max, reverse=True
                ):
                    if channel_posts >= channel_posts_count:
                        has_more = True
                        break
                    item = await self._message_data(
                        client, dialog, message, comment_limit=comment_limit, photo_dir=photo_dir
                    )
                    item_chars = len(item.get("content") or "") + sum(
                        len(c.get("content") or "") for c in item["discussion"]["comments"]
                    )
                    if channel_posts and channel_chars + item_chars > max_chars:
                        has_more = True
                        break
                    posts.append(item)
                    channel_posts += 1
                    channel_chars += item_chars
                    read_boundaries[str(channel_id)] = message.id
        return {"posts": posts, "read_boundaries": read_boundaries, "has_more": has_more}

    async def mark_read(self, boundaries: dict[str, int]) -> None:
        async with self.client() as client:
            dialogs = {str(d.id): d async for d in client.iter_dialogs()}
            for channel_id, max_id in boundaries.items():
                dialog = dialogs.get(str(channel_id))
                if dialog is None:
                    raise ValueError(f"Channel {channel_id} is no longer available")
                await client.send_read_acknowledge(dialog.input_entity, max_id=int(max_id))

    @staticmethod
    def _dialog_data(dialog) -> dict[str, Any]:
        entity = dialog.entity
        return {
            "id": dialog.id,
            "title": dialog.title,
            "username": getattr(entity, "username", None),
            "unread_count": dialog.unread_count,
            "archived": dialog.archived,
        }

    @staticmethod
    def _folder_data(folder) -> dict[str, Any]:
        title = getattr(folder, "title", "")
        return {
            "id": folder.id,
            "title": getattr(title, "text", str(title)),
            "emoticon": getattr(folder, "emoticon", None),
            "includes_all_channels": bool(getattr(folder, "broadcasts", False)),
            "explicit_channel_count": len(getattr(folder, "include_peers", [])),
        }

    async def _message_data(self, client, dialog, message, *, comment_limit: int, photo_dir: Path):
        media = self._media_data(message)
        photos = []
        if getattr(message, "photo", None):
            photo_dir.mkdir(parents=True, exist_ok=True)
            path = await client.download_media(
                message, file=str(photo_dir / f"{dialog.id}_{message.id}")
            )
            if path:
                photos.append(str(path))
        comments = []
        if comment_limit and getattr(message, "replies", None):
            try:
                async for reply in client.iter_messages(
                    dialog.input_entity, reply_to=message.id, limit=comment_limit
                ):
                    sender = await reply.get_sender()
                    comments.append(
                        {
                            "id": reply.id,
                            "date": reply.date.isoformat(),
                            "author": getattr(sender, "username", None)
                            or " ".join(
                                filter(
                                    None,
                                    [
                                        getattr(sender, "first_name", None),
                                        getattr(sender, "last_name", None),
                                    ],
                                )
                            )
                            or None,
                            "content": reply.raw_text or "",
                            "media": self._media_data(reply),
                        }
                    )
            except ValueError:
                pass
        username = getattr(dialog.entity, "username", None)
        link = f"https://t.me/{username}/{message.id}" if username else None
        return {
            "channel": {"id": dialog.id, "title": dialog.title, "username": username},
            "message_id": message.id,
            "date": message.date.isoformat(),
            "content": message.raw_text or "",
            "link": link,
            "media": media,
            "photo_paths": photos,
            "discussion": {
                "reported_count": getattr(getattr(message, "replies", None), "replies", 0) or 0,
                "comments": comments,
            },
        }

    @staticmethod
    def _media_data(message) -> dict[str, Any] | None:
        if not getattr(message, "media", None):
            return None
        file = getattr(message, "file", None)
        return {
            "kind": type(message.media).__name__,
            "mime_type": getattr(file, "mime_type", None),
            "name": getattr(file, "name", None),
            "size": getattr(file, "size", None),
        }
