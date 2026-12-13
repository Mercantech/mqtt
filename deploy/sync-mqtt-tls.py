"""Export only the broker certificate from Traefik's local ACME store."""

import argparse
import base64
import json
import os
import ssl
import subprocess
import sys
import tempfile
from pathlib import Path


def stage_certificate(directory, domain):
    source = Path(os.environ["TRAEFIK_ACME_FILE"])
    entries = json.loads(source.read_bytes())["letsencrypt"]["Certificates"]
    matches = [item for item in entries if item["domain"]["main"].lower() == domain.lower()]
    if len(matches) != 1:
        raise ValueError("Expected one certificate for the broker")

    chain, key = directory / "fullchain.pem", directory / "privkey.pem"
    chain.write_bytes(base64.b64decode(matches[0]["certificate"], validate=True))
    key.write_bytes(base64.b64decode(matches[0]["key"], validate=True))
    # Validate that the key matches, and that the certificate is valid now
    # and covers this hostname. Traefik is responsible for certificate issuance.
    ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(chain, key, password=b"")
    subprocess.run(
        ["openssl", "verify", "-partial_chain", "-trusted", chain,
         "-verify_hostname", domain, "-purpose", "sslserver", chain],
        capture_output=True, check=True, timeout=10,
    )
    return chain, key


def sync(initial):
    if os.geteuid() != 0:
        raise PermissionError("Run as root")
    os.umask(0o077)
    target = Path(os.environ["MQTT_ACCESS_DIR"])
    domain = os.environ["BROKER_DOMAIN"].strip()
    if not target.is_absolute() or not domain:
        raise ValueError("Invalid MQTT TLS configuration")
    target.mkdir(mode=0o700, parents=True, exist_ok=True)
    pending = target / ".tls-reload-pending"
    with tempfile.TemporaryDirectory(dir=target) as staging:
        files = stage_certificate(Path(staging), domain)
        pairs = [(src, target / src.name) for src in files]
        installed = all(dest.is_file() for _, dest in pairs)
        changed = not installed or any(src.read_bytes() != dest.read_bytes() for src, dest in pairs)
        if initial:
            pending.unlink(missing_ok=True)
        elif changed and installed:
            # Retry a failed reload on the next timer run, including renewals
            # which reuse the previous private key.
            pending.touch(mode=0o600)
        for src, dest in pairs:
            if changed or dest.is_symlink() or dest.stat().st_uid != 0 or dest.stat().st_mode & 0o777 != 0o600:
                src.chmod(0o600)
                os.replace(src, dest)

    if not initial and pending.exists():
        subprocess.run(["docker", "kill", "--signal", "HUP", "mqtt-pensum"],
                       capture_output=True, check=True, timeout=20)
        pending.unlink()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--initial", action="store_true", help="Install without signalling the broker")
    try:
        sync(parser.parse_args().initial)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError):
        sys.exit("MQTT TLS sync failed. Check ACME certificate, permissions and broker status.")
