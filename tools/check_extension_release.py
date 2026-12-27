#!/usr/bin/env python3
"""Read-only verification of released Google Photos Toolbox extension packages."""
import hashlib
import json
from pathlib import Path
import re
import sys
import zipfile

FILES = {
    'google-photos-toolbox-chromium-mv3.zip': None,
    'google-photos-toolbox-firefox.xpi': 'google-photos-toolbox@muhib-karim.dev',
}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def main(tag, dist, metadata):
    require(re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+', tag), 'stable tag required')
    release = json.loads(metadata.read_text())
    require(release['tag_name'] == tag and not release['draft'] and not release['prerelease'], 'expected a published stable release')
    assets = {a['name']: a for a in release['assets']}
    verified = {}
    for name in (*FILES, 'SHA256SUMS.txt'):
        path = dist / name
        require(path.is_file() and 0 < path.stat().st_size <= 10_000_000, f'missing or unexpected size: {name}')
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        require(assets[name]['digest'] == f'sha256:{digest}', f'GitHub release digest mismatch: {name}')
        verified[name] = digest
    checksums = {}
    for line in (dist / 'SHA256SUMS.txt').read_text().splitlines():
        match = re.fullmatch(r'([a-f0-9]{64})[ \t]+\*?([A-Za-z0-9][A-Za-z0-9_.-]*)', line)
        require(match and match[2] not in checksums, 'invalid checksum line or duplicate asset')
        checksums[match[2]] = match[1]
    for name, firefox_id in FILES.items():
        require(checksums.get(name) == verified[name], f'published checksum mismatch: {name}')
        with zipfile.ZipFile(dist / name) as z:
            manifests = [x for x in z.infolist() if x.filename == 'manifest.json']
            require(len(manifests) == 1 and 0 < manifests[0].file_size < 128_000, f'invalid extension manifest: {name}')
            manifest = json.loads(z.read(manifests[0]))
        require(manifest['name'] == 'Google Photos Toolbox' and manifest['version'] == tag[1:], f'extension identity/version mismatch: {name}')
        require(manifest['manifest_version'] == 3, f'wrong manifest version: {name}')
        if firefox_id:
            require(manifest['browser_specific_settings']['gecko']['id'] == firefox_id, f'wrong add-on GUID: {name}')
    print(json.dumps({'state': 'checked-release-assets-no-store-writes', 'assets': {k: verified[k] for k in FILES}}, indent=2))


if __name__ == '__main__':
    main(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]))
