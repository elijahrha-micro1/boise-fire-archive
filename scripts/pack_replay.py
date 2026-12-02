"""Pack archive data for distribution. Existing JSON URLs select the packed files first."""

from gzip import compress

from build_archive import OUT

names = ["oregon-infrared.json", "pnw-fire-growth.json", "satellite-perimeters.json"]
names.extend(path.name for prefix in ("mtn", "west") for path in OUT.glob(f"{prefix}*.json"))

for name in sorted(names):
    source = OUT / name
    if source.is_file():
        packed = compress(source.read_bytes(), compresslevel=6, mtime=0)
        source.with_name(source.name + ".gz").write_bytes(packed)
