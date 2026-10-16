const fs = require('fs');
const src = fs.readFileSync(process.argv[2], 'utf8');
const props = JSON.parse(process.argv[3] || '{}');
const script = src.slice(src.indexOf('class Component'), src.lastIndexOf('</script>'));
class DCLogic { constructor(p) { this.props = p || {}; } setState(s) { this.state = Object.assign({}, this.state, s); } }
const Component = new Function('DCLogic', script + '\nreturn Component;')(DCLogic);
const v = new Component(props).renderVals();
const re = /sc-for list="\{\{(\w+)\}\}" as="\w+" hint-placeholder-count="(\d+)"/g; let m;
while ((m = re.exec(src))) { const line = src.slice(0, m.index).split('\n').length; const val = v[m[1]]; console.log(line, m[1], 'hint', m[2], 'actual', Array.isArray(val) ? val.length : typeof val); }
