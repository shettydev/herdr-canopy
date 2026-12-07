#!/usr/bin/env python3
"""Map herdr terminal addresses to jcode session info.

Usage: jcode-info.py t2s t2v ...
Prints {"t2s": {"session": "panda", "emoji": "🐼", "server": "garden", "server_icon": "🌷", "title": "..."}}

terminal pid (shell) -> child jcode pid -> ~/.jcode/client_sessions/<pid> -> session id
session json last_pid -> ~/.jcode/servers.json entry.
"""
import json, os, subprocess, sys

HOME = os.path.expanduser("~/.jcode")
EMOJI = {
    "ant": "🐜", "bat": "🦇", "bug": "🐛", "cat": "🐱", "chicken": "🐔", "chick": "🐤", "cow": "🐮",
    "crocodile": "🐊", "cricket": "🦗", "dog": "🐶", "eagle": "🦅", "fox": "🦊", "giraffe": "🦒",
    "hamster": "🐹", "ladybug": "🐞", "lobster": "🦞", "owl": "🦉", "ox": "🐂", "pig": "🐷", "rat": "🐀",
    "ram": "🐏", "rooster": "🐓", "shrimp": "🦐", "buffalo": "🐃", "butterfly": "🦋", "badger": "🦡",
    "horse": "🐴", "koala": "🐨", "llama": "🦙", "mouse": "🐭", "otter": "🦦", "panda": "🐼",
    "peacock": "🦚", "penguin": "🐧", "shark": "🦈", "sheep": "🐑", "sloth": "🦥", "snail": "🐌",
    "snake": "🐍", "spider": "🕷️", "squid": "🦑", "t-rex": "🦖", "tiger": "🐯", "turkey": "🦃",
    "whale": "🐳", "turtle": "🐢", "rabbit": "🐰", "parrot": "🦜", "jaguar": "🐆", "lizard": "🦎",
    "monkey": "🐵", "gorilla": "🦍", "orangutan": "🦧", "camel": "🐫", "rhino": "🦏", "hippo": "🦛",
    "unicorn": "🦄", "skunk": "🦨", "raccoon": "🦝", "dolphin": "🐬", "octopus": "🐙", "zebra": "🦓",
    "dromedary": "🐪", "hog": "🐗", "boar": "🐗", "kitten": "🐈", "poodle": "🐩", "dragon": "🐉",
    "guppy": "🐟", "hatchling": "🐣", "wyvern": "🐲", "macaque": "🐒", "tigress": "🐅", "puppy": "🐕",
    "mizaru": "🙈", "iwazaru": "🙊", "kikazaru": "🙉", "retriever": "🦮", "piglet": "🐖",
    "bonehound": "🦴", "sabertooth": "🐅", "microbe": "🦠", "cactus": "🌵", "clover": "🍀",
    "sunflower": "🌻", "blossom": "🌼", "daisy": "🌼", "tulip": "🌷", "rose": "🌹", "hibiscus": "🌺",
    "maple": "🍁", "evergreen": "🌲", "palmtree": "🌴", "seedling": "🌱", "mushroom": "🍄",
    "grove": "🌳", "meadow": "🌾", "marsh": "🪷", "river": "🏞️", "creek": "💧", "brook": "🌊",
    "cliff": "🪨", "summit": "🏔️", "forest": "🌲", "garden": "🌷", "island": "🏝️", "desert": "🏜️",
    "beach": "🏖️", "harbor": "⚓", "bear": "🐻", "bird": "🐦", "blowfish": "🐡", "crab": "🦀",
    "deer": "🦌", "dove": "🕊️", "elephant": "🐘", "flamingo": "🦩", "frog": "🐸", "goat": "🐐",
    "hedgehog": "🦔", "kangaroo": "🦘", "lion": "🦁", "pawprint": "🐾", "scorpion": "🦂",
    "sauropod": "🦕", "swan": "🦢", "wolf": "🐺",
}


def session_title(meta):
    title = (meta.get("title") or "").strip()
    if title.endswith("…") and "https://github.com/" in title:
        for msg in meta.get("messages") or []:
            if msg.get("role") != "user":
                continue
            for block in msg.get("content") or []:
                if isinstance(block, dict) and block.get("type") == "text":
                    text = (block.get("text") or "").strip()
                    if text and not text.startswith("<system-reminder>"):
                        first_line = text.splitlines()[0].strip()
                        if first_line:
                            return first_line[:200]
    return title


def load(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except Exception:
        return default


def main(addrs):
    # jcode client pid -> session id
    clients = {}
    d = os.path.join(HOME, "client_sessions")
    for name in os.listdir(d) if os.path.isdir(d) else []:
        try:
            clients[int(name)] = open(os.path.join(d, name)).read().strip()
        except Exception:
            pass
    # parent pid -> [child pids]
    kids = {}
    ps = subprocess.run(["ps", "-axo", "pid=,ppid="], capture_output=True, text=True).stdout
    for line in ps.splitlines():
        parts = line.split()
        if len(parts) == 2:
            kids.setdefault(int(parts[1]), []).append(int(parts[0]))
    servers = {s.get("pid"): s for s in load(os.path.join(HOME, "servers.json"), {}).values()}

    def find_session(pid, depth=0):
        if pid in clients:
            return clients[pid]
        if depth > 3:
            return None
        for k in kids.get(pid, []):
            s = find_session(k, depth + 1)
            if s:
                return s
        return None

    out = {}
    for addr in addrs:
        try:
            t = json.loads(subprocess.run(["hc", "get", addr], capture_output=True, text=True).stdout)
        except Exception:
            continue
        sid = find_session(t.get("pid") or -1)
        if not sid:
            continue
        meta = load(os.path.join(HOME, "sessions", sid + ".json"), {})
        short = meta.get("short_name") or sid.split("_")[1]
        srv = servers.get(meta.get("last_pid")) or {}
        out[addr] = {
            "session": short,
            "emoji": EMOJI.get(short, "🤖"),
            "title": session_title(meta),
            "server": srv.get("name") or "",
            "server_icon": srv.get("icon") or "",
        }
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1:])
