import os, re, sys, gzip, urllib.request, subprocess, tempfile
out = '/home/container/chrome/libs'
os.makedirs(out, exist_ok=True)
osr = open('/etc/os-release').read()
print(osr.splitlines()[:3])
arch = 'amd64'
ident = re.search(r'^ID=(\w+)', osr, re.M).group(1)
codename = (re.search(r'^VERSION_CODENAME=(\w+)', osr, re.M) or [None, ''])[1] if False else (re.search(r'^VERSION_CODENAME=(\w+)', osr, re.M).group(1) if re.search(r'^VERSION_CODENAME=(\w+)', osr, re.M) else 'stable')
if ident == 'ubuntu':
    base = 'http://archive.ubuntu.com/ubuntu'; comps = ['main', 'universe']; suites = [codename, codename + '-updates']
else:
    base = 'http://deb.debian.org/debian'; comps = ['main']; suites = [codename]
want = ['libatk1.0-0', 'libatk1.0-0t64', 'libatk-bridge2.0-0', 'libatk-bridge2.0-0t64', 'libcups2', 'libcups2t64', 'libxcomposite1', 'libxdamage1', 'libatspi2.0-0', 'libatspi2.0-0t64']
found = {}
for s in suites:
    for c in comps:
        url = f'{base}/dists/{s}/{c}/binary-{arch}/Packages.gz'
        try:
            data = gzip.decompress(urllib.request.urlopen(url, timeout=60).read()).decode('utf8', 'ignore')
        except Exception as e:
            print('skip', url, str(e)[:60]); continue
        for blk in data.split('\n\n'):
            m = re.search(r'^Package: (\S+)', blk, re.M)
            if m and m.group(1) in want:
                f = re.search(r'^Filename: (\S+)', blk, re.M).group(1)
                found[m.group(1)] = f
print(found)
for p, f in found.items():
    d = os.path.join(tempfile.gettempdir(), os.path.basename(f))
    open(d, 'wb').write(urllib.request.urlopen(base + '/' + f, timeout=120).read())
    subprocess.run(['dpkg-deb', '-x', d, out + '/root'], check=False)
    print('ok', p)
subprocess.run('find %s/root -name "*.so*" | head -30' % out, shell=True)
