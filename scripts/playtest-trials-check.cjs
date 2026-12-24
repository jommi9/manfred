// Run by test-playtest-trials.mjs: a small game with every clock a game can use, played by the real driver.
// It shows a heading because Chromium drops key presses until a page has drawn something.
const { app } = require('electron');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const path = require('node:path');
const [directory, driverFile] = process.argv.slice(2);
app.setPath('userData', path.join(directory, 'profile'));
app.on('window-all-closed', () => {});
setTimeout(() => { console.error('Playtest trials check timed out'); app.exit(2); }, 40000);
process.on('unhandledRejection', (error) => { console.error(error); app.exit(1); });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const html = `<!doctype html><style>@keyframes m{to{transform:translateX(500px)}}#m{width:9px;height:9px;animation:m 60s linear}</style><h1>Trial game</h1><div id="m"></div><p id="t"></p><script>
const g = window.game = { x: 0, t: 0, frames: 0, ticks: 0, keys: {}, both: 0, codes: [], drag: [], phase: 'ground', late: false };
let last = performance.now(); g.began = last; g.date = Date.now();
onkeydown = e => { g.keys[e.code] = 1; g.codes.push([e.key, e.code, e.keyCode]); }; onkeyup = e => { delete g.keys[e.code]; };
onmousemove = e => { if (e.buttons === 1) g.drag.push(e.clientX); };
setInterval(() => g.ticks++, 50); setTimeout(() => { g.late = true; }, 9000);
const step = now => { const dt = (now - last) / 1000; last = now; g.frames++; g.t += dt; g.maxStep = Math.max(g.maxStep || 0, dt);
  if (g.keys.KeyW) g.x += dt * 10; if (g.keys.KeyW && g.keys.KeyD) g.both += dt;
  if (g.x > 5) { g.phase = 'air'; t.textContent = 'You are flying'; } if (g.keys.KeyB) throw new Error('boom'); requestAnimationFrame(step); };
requestAnimationFrame(step);
window.__OHMYGAME_STATE__ = () => ({ x: g.x, t: g.t, player: { phase: g.phase } });
window.__OHMYGAME_RESTORE__ = s => { g.x = s.x; g.phase = s.player.phase; };
window.all = () => ({ ...g, now: performance.now(), wall: Date.now(), made: +new Date(), isDate: new Date() instanceof Date, moved: document.getAnimations()[0].currentTime });
</script>`;
app.whenReady().then(async () => {
  const { ElectronPlaytestDriver } = require(driverFile);
  const { BrowserWindow } = require('electron');
  const server = createServer((_request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end(html));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const driver = new ElectronPlaytestDriver();
  const open = async (freeze) => {
    const { snapshot } = await driver.request({ operation: 'open', target: { runtime: 'web', url: `http://127.0.0.1:${server.address().port}/` }, viewport: { width: 640, height: 400 }, freeze });
    const window = BrowserWindow.getAllWindows()[0];
    return { id: snapshot.sessionId, snapshot, read: () => window.webContents.executeJavaScript('all()') };
  };
  const act = async (id, ...actions) => (await driver.request({ operation: 'act', sessionId: id, actions })).snapshot;
  try {
    const game = await open(true);
    assert.equal(game.snapshot.trials.frozen, true);
    const before = await game.read();
    assert.ok(before.frames >= 10, 'the game drew before it froze');
    await sleep(1500);
    const after = await game.read();
    for (const key of ['frames', 'ticks', 't', 'now', 'wall', 'made', 'moved']) assert.equal(after[key], before[key], `${key} stands still while frozen`);
    assert.ok(after.isDate);
    assert.equal((await driver.request({ operation: 'capture', sessionId: game.id })).capture.width, 640, 'a frozen game can be captured');
    await act(game.id, { type: 'wait', milliseconds: 500 });
    const ran = await game.read();
    assert.ok(ran.t - after.t > 0.4 && ran.t - after.t < 1, `0.5 s passed in the game, not the time it was frozen (${ran.t - after.t})`);
    assert.ok(ran.maxStep < 0.4, `no jump when it goes on (${ran.maxStep})`);
    assert.ok(ran.ticks - after.ticks >= 7 && ran.ticks - after.ticks <= 14, `timers went on (${ran.ticks - after.ticks})`);
    assert.ok(ran.moved > after.moved && !ran.late);
    console.log('ok freeze');

    await act(game.id, { type: 'hold', keys: ['w', 'KeyD'], milliseconds: 300 }, { type: 'hold', drag: { from: { x: 50, y: 200 }, to: { x: 250, y: 200 } }, milliseconds: 200 });
    const held = await game.read();
    assert.ok(held.both > 0.2 && held.both < 0.6, `both keys were down together (${held.both})`);
    assert.deepEqual(held.codes, [['w', 'KeyW', 87], ['d', 'KeyD', 68]]);
    assert.deepEqual(held.keys, {}, 'the keys were let go');
    assert.ok(held.drag.length > 4 && held.drag.at(-1) === 250, 'the drag moved in steps to its end');
    console.log('ok hold');

    const saved = await act(game.id, { type: 'saveMoment', name: 'start' });
    assert.equal(saved.trials.savedMoments[0].state.player.phase, 'ground');
    const flew = await act(game.id, { type: 'playUntil', keys: ['w'], milliseconds: 8000, when: [{ state: 'player.phase', equals: 'air' }, { text: 'never' }] });
    const [until] = flew.trials.playUntil;
    assert.equal(until.stopped, 'condition'); assert.equal(until.condition, 0); assert.equal(until.values['player.phase'], 'air');
    assert.ok(until.elapsedMs < 2000 && (await game.read()).x < 6.5, 'it stopped soon after taking off');
    await act(game.id, { type: 'goToMoment', name: 'start' });
    assert.equal((await game.read()).phase, 'ground');
    console.log('ok moments');

    const still = await act(game.id, { type: 'playUntil', milliseconds: 5000, when: [{ state: 'x', stillFor: 400 }] });
    assert.equal(still.trials.playUntil[0].stopped, 'condition');
    assert.equal((await act(game.id, { type: 'playUntil', milliseconds: 200 })).trials.playUntil[0].stopped, 'time');
    await assert.rejects(act(game.id, { type: 'playUntil', milliseconds: 200, when: [{ state: 'player.fase', equals: 'air' }] }), /player\.fase is not in the game's state, which has: x, t, player\.phase/);
    const broke = await act(game.id, { type: 'playUntil', keys: ['b'], milliseconds: 5000 }, { type: 'press', key: 'z' });
    assert.equal(broke.trials.playUntil[0].stopped, 'error'); assert.equal(broke.trials.playUntil[0].skipped, 1);
    assert.ok(broke.logs.some((log) => log.message.includes('boom')));
    await driver.request({ operation: 'close', sessionId: game.id });
    console.log('ok playUntil');

    const plain = await open(undefined);
    assert.equal(plain.snapshot.trials, undefined);
    const first = await plain.read(); await sleep(300);
    assert.ok((await plain.read()).frames > first.frames, 'without freeze the game runs on');
    const [flown] = (await act(plain.id, { type: 'playUntil', keys: ['w'], milliseconds: 5000, when: [{ text: 'You are flying' }] })).trials.playUntil;
    assert.equal(flown.stopped, 'condition');
    console.log('ok without freeze');
    driver.close(); server.close(); app.exit(0);
  } catch (error) { console.error(error.message, error.stack); app.exit(1); }
});
