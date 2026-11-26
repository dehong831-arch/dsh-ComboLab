import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile

root = Path(__file__).resolve().parents[1] / 'stage2'
compat = '0.2.2-rc.4 || 0.2.2-rc.5'
outputs = {}
for name in ('theme', 'panel'):
    source = root / 'fixtures/src' / name
    contents = {}
    for path in sorted(source.iterdir()):
        data = path.read_bytes()
        if path.name == 'package.json':
            manifest = json.loads(data)
            manifest['version'] = '1.0.1'
            manifest['engines']['dsh'] = compat
            data = (json.dumps(manifest, indent=2) + '\n').encode()
        contents[path.name] = data
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode='w', format=tarfile.USTAR_FORMAT) as archive:
        for file, data in contents.items():
            entry = tarfile.TarInfo('package/' + file)
            entry.size = len(data)
            entry.mode = 0o644
            archive.addfile(entry, io.BytesIO(data))
    target = root / 'fixtures/archives' / f'{name}-web022.tgz'
    data = gzip.compress(buffer.getvalue(), mtime=0)
    with target.open('xb') as out:
        out.write(data)
    outputs[name] = (target.name, hashlib.sha256(data).hexdigest())
for name in ('clear', 'blocked'):
    spec = json.loads((root / f'specs/{name}.json').read_bytes())
    for plugin in spec['plugins']:
        archive, sha = outputs[plugin['name'].split('-')[-1]]
        plugin.update(version='1.0.1', archive=f'../fixtures/archives/{archive}', sha256=sha)
    data = (json.dumps(spec, indent=2) + '\n').encode()
    with (root / f'specs/{name}-web022.json').open('xb') as out:
        out.write(data)
    print(name, hashlib.sha256(data).hexdigest())
