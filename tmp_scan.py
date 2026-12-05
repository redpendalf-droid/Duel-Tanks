import io,re
s=io.open('src/world/CameraRig.js',encoding='utf-8').read()
print(len(s))
for m in re.finditer(r'^  (?:async )?([a-zA-Z]+)\(([^)]*)\)', s, re.M):
    print(m.group(1), '(', m.group(2), ')')
print([l for l in s.splitlines() if 'position' in l and 'this.camera' in l][:12])
