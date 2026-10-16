import pathlib, re, sys
root = pathlib.Path(sys.argv[1])
parts = root / 'parts'
shell = (parts / 'shell.html').read_text()
header = (parts / 'header.html').read_text()
blocks = (parts / 'blocks.html').read_text()
extra_d = (parts / 'blocks_d.html').read_text()
common = (parts / 'common.js').read_text()
helpers_d = (parts / 'helpers_d.js').read_text()
OUT = {'C': 'MemberC', 'R': 'Rewards', 'I': 'RewardsIdCheck', 'F': 'RewardsFrameCompare', 'M': 'Missing', 'BR': 'Brands', 'BS': 'BrandsStates'}
OPTIONAL = {'<!--@SHELL-->\n', '<!--@HEADER-->\n', '<!--@PANELBLOCKS-->\n'}  # section-only boards (I) have no shell
for name in ['C', 'R', 'I', 'F', 'M', 'BR', 'BS']:  # page 3 = layout C (owner, 2026-10-14); R = Rewards and compensation; I = its Member ID states
    src = (parts / f'{name}.html').read_text()
    blk = blocks.replace('<!--@EXTRA-->\n', extra_d)
    panel_blk = blk.replace('<sc-for list="{{blocks}}"', '<sc-for list="{{panelBlocks}}"', 1)
    assert panel_blk != blk
    for marker, body in [('<!--@SHELL-->\n', shell), ('<!--@HEADER-->\n', header), ('<!--@BLOCKS-->\n', blk), ('<!--@PANELBLOCKS-->\n', panel_blk), ('//@COMMON\n', common + helpers_d)]:
        if marker in OPTIONAL and src.count(marker) == 0:
            continue
        assert src.count(marker) == 1, (name, marker)
        src = src.replace(marker, body)
    # Importable boards: the helmet keeps only the font link and body{margin:0}; controls inherit the font inline.
    src = src.replace('body{margin:0;background:#F4F6F5}\nbutton,input,select{font:inherit}\n:focus-visible{outline:2px solid #00805F;outline-offset:2px}\n', 'body{margin:0}\n')
    src = re.sub(r'(<(?:button|input|select)\b[^>]*?style=")', r'\1font: inherit; ', src)
    out = root / 'project' / f'{OUT[name]}.dc.html'
    out.write_text(src)
    print(out.name, len(src))
