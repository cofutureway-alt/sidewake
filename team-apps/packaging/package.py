"""Create source and self-contained Windows deliveries, excluding live data."""
from pathlib import Path
import argparse
import hashlib
import json
import subprocess
import zipfile
import shutil

VERSION = '2.0.0'
app = Path(__file__).resolve().parents[1]
repo = app.parent
parser = argparse.ArgumentParser()
parser.add_argument('--node', required=True)
parser.add_argument('--output', default=str(app / 'deliveries'))
args = parser.parse_args()
node = Path(args.node).resolve()
engine = repo / 'engine/bin/altkeeper.exe'
# The licence of AltKeeper requires that these travel with the program.
engine_licenses = [engine.with_name(name) for name in
                   ['ALTKEEPER-LICENSE', 'ALTKEEPER-THIRD-PARTY-NOTICES.md']]
connector = app / 'connector/bin/Sidewake-Connector.exe'
for path in [node, engine, *engine_licenses, connector, app / 'dist/index.html']:
    if not path.is_file():
        raise SystemExit(f'Missing required build artifact: {path}')
# The bundle ships no Visual C++ runtime DLLs.
if b'vcruntime140' in engine.read_bytes().lower():
    raise SystemExit('The engine needs vcruntime140.dll. Build it with a static C runtime (crt-static).')
out = Path(args.output).resolve()
if out.is_relative_to(repo) and out != app / 'deliveries':
    raise SystemExit('Use the default deliveries folder or an output folder outside the repository')
out.mkdir(parents=True, exist_ok=True)
standalone = out / connector.name
shutil.copy2(connector, standalone)
blocked_dirs = {'.git', '.data', '.build-cache', '.video_agent', 'artifacts', 'backups', 'deliveries',
                '__pycache__', '.cache'}

def private(path):
    name = path.name
    return (name.startswith('.env') and name != '.env.example') or '.sqlite' in name \
        or name.endswith(('.tsbuildinfo', '.ipa'))

def files(directory, modules=False):
    for path in sorted(directory.iterdir()):
        if path == app / 'deploy/runtime':
            continue
        if path.is_symlink() or path.name in blocked_dirs or path.name == 'node_modules' and not modules:
            continue
        if path.is_dir():
            yield from files(path, modules)
        elif path.is_file() and not private(path):
            yield path

root_files = ['.dockerignore', '.gitignore', '.gitattributes', '.editorconfig', 'LICENSE', 'README.md',
              'SECURITY.md', 'CONTRIBUTING.md', 'CHANGELOG.md', 'start.cmd', 'start.sh']
source_path = out / f'Sidewake-{VERSION}-Source.zip'
with zipfile.ZipFile(source_path, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
    for name in root_files:
        if (repo / name).is_file():
            archive.write(repo / name, f'sidewake/{name}')
    for directory in ['docs', 'engine', 'team-apps']:
        for path in files(repo / directory):
            # Compiled engine and connector files are not source.
            if path.is_relative_to(repo / 'engine/bin') or path.is_relative_to(app / 'connector/bin') \
                    or path.is_relative_to(app / 'connector/target'):
                continue
            archive.write(path, f'sidewake/{path.relative_to(repo).as_posix()}')

windows_path = out / f'Sidewake-{VERSION}-Windows.zip'
prefix = 'Sidewake'
with zipfile.ZipFile(windows_path, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
    archive.write(node, f'{prefix}/node.exe')
    for path in [engine, *engine_licenses]:
        archive.write(path, f'{prefix}/engine/bin/{path.name}')
    archive.write(app / 'packaging/Start-Sidewake.cmd', f'{prefix}/Start-Sidewake.cmd')
    archive.write(repo / 'LICENSE', f'{prefix}/LICENSE')
    node_version = subprocess.check_output([str(node), '--version'], text=True, encoding='utf-8').strip()
    if node_version != 'v24.15.0':
        raise SystemExit('This delivery includes the Node.js v24.15.0 license; use its matching runtime or update the license asset.')
    license_text = (app / 'packaging/NODE_LICENSE.txt').read_text(encoding='utf-8')
    archive.writestr(f'{prefix}/NODE_LICENSE.txt', license_text)
    for name in ['package.json', 'package-lock.json', 'README.md', '.env.example', 'vite.config.ts', 'tsconfig.json']:
        archive.write(app / name, f'{prefix}/app/{name}')
    for directory in ['server', 'scripts', 'web', 'docs', 'dist', 'node_modules']:
        for path in files(app / directory, modules=True):
            archive.write(path, f'{prefix}/app/{path.relative_to(app).as_posix()}')
    # Only the current connector: older build output can sit next to it.
    archive.write(connector, f'{prefix}/app/connector/bin/{connector.name}')
    archive.writestr(f'{prefix}/OPEN-FIRST.txt',
        'Sidewake\n\nRun Start-Sidewake.cmd, then open http://127.0.0.1:4311.\n'
        'Create the first administrator account. There are no default credentials or sample apps.\n'
        'Read app/README.md before using it with a real iPhone.\n'
        'This local Windows bundle does not set up a VPN server.\n')

for path in [source_path, windows_path]:
    with zipfile.ZipFile(path) as archive:
        bad = archive.testzip()
        if bad:
            raise SystemExit(f'Corrupt delivery member: {bad}')
        names = archive.namelist()
        if any('/.data/' in name or name.endswith('/.env') or '/deploy/runtime/' in name or '/.git/' in name for name in names):
            raise SystemExit('Live data or secrets were found in a delivery')
manifest = []
for path in [source_path, windows_path, standalone]:
    with path.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    manifest.append({'file': path.name, 'bytes': path.stat().st_size, 'sha256': digest})
(out / 'SHA256SUMS.txt').write_text('\n'.join(f'{row["sha256"]}  {row["file"]}' for row in manifest) + '\n', encoding='utf-8')
(out / 'manifest.json').write_text(json.dumps({'product': 'Sidewake', 'version': VERSION, 'files': manifest,
    'live_data_included': False}, indent=2), encoding='utf-8')
print(json.dumps(manifest, indent=2))
