#!/usr/bin/env python3
"""Exercise the image's OpenSSL and Python TLS validation without network access."""

from __future__ import annotations

import ssl
import subprocess
import tempfile
from pathlib import Path


def exchange(client_context: ssl.SSLContext, server_context: ssl.SSLContext, hostname: str) -> None:
    client_in, client_out = ssl.MemoryBIO(), ssl.MemoryBIO()
    server_in, server_out = ssl.MemoryBIO(), ssl.MemoryBIO()
    client = client_context.wrap_bio(client_in, client_out, server_hostname=hostname)
    server = server_context.wrap_bio(server_in, server_out, server_side=True)
    client_ready = server_ready = False
    for _ in range(20):
        for connection, outgoing, peer_in in (
            (client, client_out, server_in),
            (server, server_out, client_in),
        ):
            try:
                connection.do_handshake()
                if connection is client:
                    client_ready = True
                else:
                    server_ready = True
            except ssl.SSLWantReadError:
                pass
            peer_in.write(outgoing.read())
        if client_ready and server_ready:
            break
    else:
        raise AssertionError("TLS handshake did not complete")
    payload = b"unrender TLS runtime check"
    assert client.write(payload) == len(payload)
    server_in.write(client_out.read())
    assert server.read(len(payload)) == payload
    assert server.write(payload) == len(payload)
    client_in.write(server_out.read())
    assert client.read(len(payload)) == payload


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="unrender-tls-") as directory:
        cert, key = Path(directory) / "cert.pem", Path(directory) / "key.pem"
        subprocess.run(
            [
                "openssl",
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-keyout",
                str(key),
                "-out",
                str(cert),
                "-days",
                "1",
                "-subj",
                "/CN=localhost",
                "-addext",
                "subjectAltName=DNS:localhost",
            ],
            check=True,
            capture_output=True,
            timeout=20,
        )
        server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        server.load_cert_chain(cert, key)
        trusted = ssl.create_default_context(cafile=str(cert))
        exchange(trusted, server, "localhost")
        for context, hostname, reason in (
            (ssl.create_default_context(), "localhost", "untrusted certificate"),
            (trusted, "wrong.example", "hostname mismatch"),
        ):
            try:
                exchange(context, server, hostname)
            except ssl.SSLCertVerificationError:
                pass
            else:
                raise AssertionError(f"Accepted {reason}")
    print(f"{ssl.OPENSSL_VERSION}: trusted TLS exchange and both rejection checks passed")


if __name__ == "__main__":
    main()
