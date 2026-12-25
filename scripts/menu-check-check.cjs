// Run by test-playtest-trials.mjs: checkMenus on a small game whose menus have one planted fault of each kind.
const { app } = require('electron');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const path = require('node:path');
const [directory, driverFile] = process.argv.slice(2);
app.setPath('userData', path.join(directory, 'menu-profile'));
app.on('window-all-closed', () => {});
setTimeout(() => { console.error('Menu check timed out'); app.exit(2); }, 150000);
process.on('unhandledRejection', (error) => { console.error(error); app.exit(1); });
const html = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>
*{box-sizing:border-box}body{margin:0;overflow:hidden;height:100vh;font:16px sans-serif}section{display:none;padding:10px}section.show{display:block}button,.box,input,a,label{margin:4px;height:40px}a,label{display:inline-block}
.box{display:inline-block;cursor:pointer;background:#ddd;padding:8px}#tiny{height:16px;padding:0}#far{position:fixed;left:700px;top:300px}
#banner{display:none;position:fixed;left:0;right:0;bottom:0;height:80px;background:#fc0}#low{position:fixed;left:10px;bottom:20px}@media(max-width:500px){#banner{display:block}}
canvas{width:300px;height:200px;background:#246}</style>
<section id="title" class="show"><h1>Menu game</h1>
<button id="play">Play</button><button id="settings">Settings</button><button id="credits">Credits</button><button id="dead">Trophies</button><button id="click">Gallery</button>
<button id="boom">Daily quest</button><button id="buy">Buy coins</button><button id="tiny">News</button><button id="far">Skins</button><button id="low">Help</button><button id="mute">Sound: on</button>
<a href="https://example.com/more">More games</a><div class="box" id="extras">Extras</div><input id="who" placeholder="Your name"><p id="said"></p><p id="clock"></p></section>
<section id="options"><h2>Settings</h2><label><input type="checkbox" id="shake"> Shake</label><label>Volume <input type="range" id="volume" min="0" max="10" value="5"></label><button id="back">Back</button></section>
<section id="who-made"><h2>Credits</h2><p>Made by us</p></section>
<section id="game"><canvas></canvas></section>
<section id="paused"><h2>Paused</h2><button id="resume">Resume</button><button id="quit">Quit to title</button></section><div id="banner"></div><script>
const $ = id => document.getElementById(id), show = id => { document.querySelectorAll('section').forEach(s => s.classList.toggle('show', s.id === id)); at = id; };
let at = 'title', started = false, ticks = 0; const say = text => { $('said').textContent = text; };
window.presses = JSON.parse(localStorage.presses || '[]');
$('play').onclick = () => { if (started) throw new Error('started twice'); started = true; setTimeout(() => { show('game'); started = false; }, 350); };
$('settings').onclick = () => show('options'); $('back').onclick = () => show('title'); $('credits').onclick = () => show('who-made');
$('click').onclick = () => { const a = new AudioContext(), o = a.createOscillator(); o.start(); o.stop(a.currentTime + .01); };
$('boom').onclick = () => { throw new Error('no quest today'); }; $('buy').onclick = () => { throw new Error('bought'); };
$('tiny').onclick = () => say('news'); $('far').onclick = () => say('skins'); $('low').onclick = () => say('help'); $('extras').onclick = () => say('extras');
$('mute').onclick = () => { $('mute').textContent = $('mute').textContent.endsWith('on') ? 'Sound: off' : 'Sound: on'; };
$('shake').checked = localStorage.shake === '1'; $('shake').onchange = () => { localStorage.shake = $('shake').checked ? '1' : '0'; };
$('resume').onclick = () => show('game'); $('quit').onclick = () => show('title');
setInterval(() => { $('clock').textContent = ++ticks; }, 100);
addEventListener('keydown', e => { if ('wasd'.includes(e.key)) e.preventDefault(); if (e.key === 'Escape') { if (at === 'options') show('title'); else if (at === 'game') show('paused'); else if (at === 'paused') show('game'); } });
</script>`;
app.whenReady().then(async () => {
  const { ElectronPlaytestDriver } = require(driverFile);
  const pages = { '/': html, '/canvas': '<!doctype html><h1>Drawn</h1><canvas></canvas>' };
  const server = createServer((request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end(pages[new URL(request.url, 'http://x').pathname] ?? ''));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const driver = new ElectronPlaytestDriver();
  const open = async (where, more) => (await driver.request({ operation: 'open', target: { runtime: 'web', url: `http://127.0.0.1:${server.address().port}${where}` }, viewport: { width: 1000, height: 600 }, ...more })).snapshot.sessionId;
  try {
    const id = await open('/');
    const { report, pictures } = await driver.request({ operation: 'checkMenus', sessionId: id, seconds: 90 });
    if (process.env.SHOW_REPORT) console.log(JSON.stringify(report, null, 1));
    const about = (kind, name, size) => report.problems.find((problem) => problem.kind === kind && (!name || problem.controls?.includes(name)) && (!size || problem.size === size));
    const screen = (heading) => report.screens.find((item) => item.heading === heading) ?? assert.fail(`no screen ${heading}`);
    assert.equal(report.unfinished, undefined);
    assert.equal(report.screens.length, 5, 'the title, settings, credits, game and pause screens, each once');
    const [title, settings, credits, paused] = ['Menu game', 'Settings', 'Credits', 'Paused'].map(screen);
    const game = report.screens.find((item) => !item.controls.length && item !== credits);
    assert.deepEqual(title.leadsTo, { Settings: settings.id, Credits: credits.id, Play: game.id });
    assert.equal(paused.leadsTo['Quit to title'], title.id);
    assert.deepEqual(paused.route, ['Play', 'Escape']);
    assert.equal(pictures.length, 5);
    console.log('ok finds every screen');

    assert.equal(about('nothing', 'Trophies').sure, true);
    assert.match(about('nothing', 'Gallery').detail, /only played a sound/);
    assert.equal(about('nothing', 'Gallery').sure, false);
    assert.match(about('error', 'Daily quest').detail, /no quest today/);
    assert.ok(about('no way back')?.screen === credits.id);
    assert.ok(about('covered', 'Help', 'phone upright')); assert.ok(about('off screen', 'Skins', 'phone upright')); assert.ok(about('too small', 'News', 'phone upright'));
    assert.deepEqual(about('keyboard', 'Extras').controls, ['Extras']);
    assert.ok(about('typing', 'Your name'));
    assert.deepEqual(about('not kept').controls, ['Volume']);
    assert.match(about('pressed twice', 'Play').detail, /started twice/);
    console.log('ok finds every planted fault');

    const healthy = ['Settings', 'Credits', 'Back', 'Shake', 'Resume', 'Quit to title', 'Sound: on'];
    assert.deepEqual(report.problems.filter((problem) => problem.controls?.some((name) => healthy.includes(name))), [], 'nothing is said of buttons that work');
    assert.equal(report.problems.filter((problem) => problem.sure).length, 8, 'and nothing else is called sure');
    assert.ok(!JSON.stringify(report.problems).includes('bought'));
    assert.deepEqual(report.notPressed.map((entry) => entry.controls), [['More games (example.com)'], ['Buy coins']]);
    console.log('ok leaves the rest alone');

    const after = (await driver.request({ operation: 'inspect', sessionId: id })).snapshot;
    assert.ok(after.text.includes('Menu game') && after.viewport.width === 1000, 'the session goes on from the first screen');
    await driver.request({ operation: 'close', sessionId: id });
    const drawn = await open('/canvas');
    await assert.rejects(driver.request({ operation: 'checkMenus', sessionId: drawn, seconds: 10 }), /No buttons were found/);
    const frozen = await open('/', { freeze: true });
    await assert.rejects(driver.request({ operation: 'checkMenus', sessionId: frozen, seconds: 10 }), /without freeze/);
    console.log(`ok says when it can't (${report.pressed} buttons in ${report.seconds} s)`);
    driver.close(); server.close(); app.exit(0);
  } catch (error) { console.error(error.message, error.stack); app.exit(1); }
});
