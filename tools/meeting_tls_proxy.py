"""Loopback TLS reverse proxy supporting HTTP and raw WebSocket upgrades."""
import asyncio
from pathlib import Path
import ssl

root = Path(__file__).resolve().parents[1]
tls = root / '.local/media/tls'

async def forward(reader, writer):
    try:
        while data := await reader.read(65536):
            writer.write(data)
            await writer.drain()
    finally:
        writer.close()

async def handle(reader, writer):
    upstream = None
    try:
        other, upstream = await asyncio.open_connection('127.0.0.1', 17880)
        await asyncio.gather(forward(reader, upstream), forward(other, writer))
    except (ConnectionError, OSError):
        pass
    finally:
        writer.close()
        if upstream:
            upstream.close()

async def main():
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(tls / 'server-cert.pem', tls / 'server-key.pem')
    server = await asyncio.start_server(handle, '127.0.0.1', 17885, ssl=context)
    print('Lab TLS/WSS proxy: 127.0.0.1:17885', flush=True)
    async with server:
        await server.serve_forever()

if __name__ == '__main__':
    asyncio.run(main())
