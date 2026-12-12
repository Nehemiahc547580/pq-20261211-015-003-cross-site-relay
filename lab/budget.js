const main = 'main.js';

function startup(bundle) {
  const files = new Map(bundle.map(entry => [entry.url, entry]));
  const seen = new Set();
  function touch(path) {
    if (seen.has(path)) return;
    const file = files.get(path);
    if (!file) throw new Error('构建清单缺少脚本 ' + path);
    seen.add(path);
    for (const linked of file.staticImports) touch(linked);
  }
  touch(main);
  const loaded = [...seen].map(path => files.get(path));
  return {
    urls: [...seen],
    bytes: loaded.reduce((sum, item) => sum + item.bytes, 0),
    gzip: loaded.reduce((sum, item) => sum + item.gzip, 0),
  };
}

const STARTUP_LIMIT = 10500;

export function budget(manifest) {
  const single = startup(manifest.single);
  const split = startup(manifest.split);
  const early = new Set(split.urls);
  const delayed = manifest.split.filter(item => !early.has(item.url));
  const splitSources = delayed.flatMap(item => item.sources);
  const features = ['calendar', 'ticket', 'history', 'staff', 'report', 'suggestions', 'assist', 'relay'];
  const missing = features.filter(name => !splitSources.includes('web/' + name + '.js'));
  if (missing.length) throw new Error('应延迟加载的界面进入首屏 ' + missing.join('、'));
  if (split.bytes >= single.bytes * .7) throw new Error('拆包首屏脚本未低于基线七成');
  if (split.bytes > STARTUP_LIMIT) throw new Error('拆包首页初始脚本 ' + split.bytes + ' 字节超过上限 ' + STARTUP_LIMIT);
  return {single, split, startupLimit: STARTUP_LIMIT,
    delayed: delayed.map(item => ({url: item.url, bytes: item.bytes, gzip: item.gzip}))};
}
