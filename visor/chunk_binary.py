"""MCV1: compact UTF-8 metadata plus aligned little-endian storage words."""
import base64
import json
import struct


def encode_chunk(data):
    payload = bytearray()
    ranges = {}
    def storage(s):
        raw = base64.b64decode(s['words'], validate=True)
        if len(raw) % 4:
            raise ValueError('unaligned storage words')
        if raw not in ranges:
            ranges[raw] = (len(payload), len(raw)//4)
            payload.extend(raw)
        return {**{k:v for k,v in s.items() if k not in ('words','storages')},
                'wordRange': ranges[raw]}
    sections = []
    for s in data['sections']:
        section = storage(s)
        if 'storages' in s:
            section['storages'] = [storage(layer) for layer in s['storages']]
        sections.append(section)
    meta = json.dumps({**data,'sections':sections},ensure_ascii=False,separators=(',',':')).encode('utf-8')
    padding = (-len(meta)) % 4
    return b'MCV1' + struct.pack('<I',len(meta)) + meta + b'\0'*padding + payload
