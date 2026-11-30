// Run: node check-journal.js [path-to-html]
// Boots the app script against a fake localStorage and verifies saved history is never silently erased.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(process.argv[2] ?? `${__dirname}/index.html`, 'utf8');
const script = html.match(/<script>\r?\n([\s\S]*?)<\/script>/)[1];
const KEY = 'my-workouts.journal.v1';

function boot(store, {broken = false} = {}) {
  // Minimal DOM stand-in: unknown methods are no-ops.
  const el = () => new Proxy({dataset: {}, querySelector: () => el(), querySelectorAll: () => []},
    {get: (t, k) => (k in t ? t[k] : () => el())});
  const fail = () => { throw new Error('storage blocked'); };
  const localStorage = broken ? {getItem: fail, setItem: fail, removeItem: fail} : {
    getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; }
  };
  const ctx = {
    document: {querySelector: () => el(), querySelectorAll: () => [], getElementById: () => null,
      createElement: () => el(), body: el()},
    window: {addEventListener() {}, scrollTo() {}, scrollY: 0}, history: {replaceState() {}}, localStorage, Intl,
    navigator: {}, location: {protocol: 'file:'}
  };
  vm.createContext(ctx);
  vm.runInContext(script + `;globalThis.T = {saveJournal, normalizeJournal, withSet, withoutSet, nextSetGuess,
    restSeconds, rowsById, workoutsById, isPersonalBest, sessionVolume, previousSessionDate, rowSetsOn, workoutSummaryMarkup, resumeRow, focusActionsMarkup,
    backupReminderMarkup, dateToday, nextVariantIndex, muscleMapProfile, muscleProfiles, extraExercises, demoVideos, rows, focusedViewBox, shoulderRegions, renderShoulderSide, equipmentMatches, compatibleAlternatives, adoptCatalogOption, catalog, catalogCard, setReference(id) { referenceRow = id; }, workoutHistory, progressMarkup, exerciseHistory, loadFormMarkup, photoURL, visualMuscleGroups, get journal() { return journal; }}`, ctx);
  return ctx.T;
}

// Today's workout advances through exercises, including sets logged on alternate variants.
{
  const app = boot({});
  const workout = app.workoutsById.get('push');
  const [first, second] = workout.rows;
  const today = app.dateToday();
  const logSets = (row, count, date = today, variantIndex = 0) => {
    const option = row.variants[variantIndex];
    const key = row.id + ':' + option.id;
    app.saveJournal(state => {
      for (let i = 0; i < count; i++) {
        state.lifts[key] = app.withSet(state.lifts[key] ?? [],date,{weight:18,reps:8},option.id);
      }
    });
  };
  const summary = () => app.workoutSummaryMarkup(workout);
  const savedFocus = {rowId:first.id,date:today};
  assert.equal(app.resumeRow(workout,savedFocus)?.id,first.id);
  assert.equal(app.resumeRow(workout,{...savedFocus,date:'2020-01-01'}),undefined);
  assert.equal(app.resumeRow(app.workoutsById.get('pull'),savedFocus),undefined);
  logSets(first, first.sets, '2020-01-01');
  assert.ok(summary().includes(`data-next-exercise="${first.id}"`));
  assert.match(summary(), /value="0"/);
  logSets(first, first.sets - 1);
  assert.ok(summary().includes(`data-next-exercise="${first.id}"`));
  assert.equal(app.resumeRow(workout,savedFocus)?.id,first.id);
  logSets(first, 1, today, 1);
  assert.match(summary(), /value="1"/);
  assert.ok(summary().includes(`data-next-exercise="${second.id}"`));
  assert.equal(app.resumeRow(workout,savedFocus)?.id,second.id);
  assert.ok(app.focusActionsMarkup(first).includes(`data-focus-row="${second.id}"`));
  assert.doesNotMatch(summary(), /%/);
  for (const row of workout.rows.slice(1)) logSets(row, row.sets);
  assert.ok(summary().includes(`value="${workout.rows.length}"`));
  assert.doesNotMatch(summary(), /data-next-exercise/);
  assert.match(app.focusActionsMarkup(first), /data-show-results/);
  assert.equal(app.resumeRow(workout,savedFocus),undefined);
}

// Detailed illustrations preserve the muscle target and regional emphasis.
{
  const app = boot({});
  assert.ok(app.visualMuscleGroups('upperChest').groups.includes('CHEST'));
  assert.equal(app.visualMuscleGroups('upperChest').focus, 'upper');
  assert.equal(app.visualMuscleGroups('lowerChest').focus, 'lower');
  assert.ok(app.visualMuscleGroups('hamstrings').groups.includes('HAMSTRINGS'));
  assert.equal(app.visualMuscleGroups('rotate').groups.length, 0);
  const artContext = {};
  vm.createContext(artContext);
  const art = vm.runInContext(fs.readFileSync(`${__dirname}/musclemap-data.js`, 'utf8') + '\nMUSCLE_ART;', artContext);
  for (const key of Object.keys(app.muscleProfiles)) {
    if (app.shoulderRegions(key).length || key === 'rotate') continue;
    const profile = app.visualMuscleGroups(key);
    for (const group of profile.groups) {
      assert.ok(art[profile.view].some(path => path.group === group), `Missing detailed illustration: ${key}/${group}`);
    }
    assert.ok(profile.groups.length, `Missing muscle groups: ${key}`);
  }
}

// The focused map crops around the target and deltoid heads use a side view.
{
  const app = boot({});
  const box = app.focusedViewBox([{x:10,y:20,width:4,height:5}], 2);
  assert.deepEqual(Array.from(box), [8,18,8,9]);
  assert.deepEqual(Array.from(app.shoulderRegions('frontDelt')), ['front']);
  assert.deepEqual(Array.from(app.shoulderRegions('sideDelt')), ['side']);
  assert.deepEqual(Array.from(app.shoulderRegions('rearDelt')), ['back']);
  assert.deepEqual(Array.from(app.shoulderRegions('shoulderPress')), ['front','side']);
  assert.deepEqual(Array.from(app.shoulderRegions('rotate')), []);
  assert.equal(app.focusedViewBox([]), null);
  const target = {innerHTML:''};
  app.renderShoulderSide(target, ['side']);
  assert.ok(target.innerHTML.includes('shoulder-side-reference.png'));
  assert.ok(!target.innerHTML.includes('<rect'));
  assert.ok(target.innerHTML.includes('החלק הצידי'));
}

// New cable and abdominal movements must include demonstrations and two poses.
{
  const app = boot({});
  for (const id of ['cablePreacherNew','highCableCurlNew','lyingCableCurlNew','lyingCableTriNew','inclineCableTriNew','lowCableTriNew','cableWristNew','cableReverseNew','seatedCableCrunchNew','crossCrunchNew','declineReverseNew','benchLegRaiseNew','jackknifeNew']) {
    assert.ok(app.extraExercises.some(option => option.id === id), `Missing exercise: ${id}`);
    assert.match(app.demoVideos[id], /^[\w-]{11}$/);
    const media = html.match(new RegExp(`<script[^>]+id="media-${id}"[^>]*>(.*?)</script>`));
    assert.equal(JSON.parse(media[1]).frames.length, 2);
  }
  assert.ok(app.equipmentMatches('cableBar','biceps').some(entry => entry.id === 'cablePreacherNew'));
  assert.ok(app.equipmentMatches('declineBench','abs').some(entry => entry.id === 'declineReverseNew'));
  assert.ok(!app.equipmentMatches('flatBench','abs').some(entry => entry.id === 'declineReverseNew'));
  assert.ok(app.photoURL('/9j/example').startsWith('data:image/jpeg;base64,'));
  assert.ok(app.photoURL('UklGexample').startsWith('data:image/webp;base64,'));
}

// A newly added catalog item or workout variant must not silently lose media.
{
  const app = boot({});
  const options = [...app.rows.flatMap(row => row.variants), ...app.extraExercises];
  for (const option of options) {
    assert.match(app.demoVideos[option.id], /^[\w-]{11}$/, `Missing video: ${option.id}`);
    assert.ok(html.includes(`id="media-${option.id}"`) || ['barsKnees','barsLegs'].includes(option.id), `Missing images: ${option.id}`);
  }
}

const saveHeight = app => app.saveJournal(state => { state.height = 180; });
const parked = store => Object.keys(store).filter(k => k.startsWith(KEY + '.unreadable.')).map(k => store[k]);

// 1. Corrupt JSON: original text survives a save.
{
  const store = {[KEY]: '{bad'};
  saveHeight(boot(store));
  assert.deepEqual(parked(store), ['{bad']);
  assert.equal(JSON.parse(store[KEY]).height, 180);
}

// 2. Unknown future version: preserved, not overwritten.
{
  const future = JSON.stringify({version: 2, body: [{date: '2026-11-01', weight: 80}]});
  const store = {[KEY]: future};
  saveHeight(boot(store));
  assert.deepEqual(parked(store), [future]);
}

// 3. History for an exercise the program no longer has: kept through a save.
{
  const old = [{date: '2026-11-01', weight: 50, reps: 8}];
  const store = {[KEY]: JSON.stringify({version: 1, lifts: {'old-row:oldId': old}})};
  saveHeight(boot(store));
  assert.deepEqual(JSON.parse(store[KEY]).lifts['old-row:oldId'], old);
}

// 4. Storage blocked: save reports failure, nothing is thrown.
assert.equal(saveHeight(boot({}, {broken: true})), false);

// 5. Normal path still works and a second save does not park anything.
{
  const store = {};
  const app = boot(store);
  saveHeight(app);
  app.saveJournal(state => { state.body.push({date: '2026-11-02', weight: 81}); });
  assert.equal(JSON.parse(store[KEY]).body.length, 1);
  assert.deepEqual(parked(store), []);
}

// ---- Sets ----
const app = boot({});
const plain = value => JSON.parse(JSON.stringify(value)); // vm objects -> comparable plain objects
const D1 = '2026-11-20', D2 = '2026-11-24';

// A repeated exercise retains its prior sets across different workout slots.
{
  const store = {};
  const a = boot(store);
  const row = a.rowsById.get('incline-curl');
  const option = a.catalog.get('highCableCurlNew').option;
  a.adoptCatalogOption(row,a.catalog.get(option.id));
  a.saveJournal(state => {
    state.lifts['arms-curl:'+option.id] = a.withSet([],D1,{weight:25,reps:9},option.id);
  });
  const html = a.loadFormMarkup(row,option,D2);
  assert.match(html, /value="25"/);
  assert.match(html, /value="9"/);
  assert.match(html, /פעם שעברה/);
  assert.match(html, /data-progress-key="incline-curl:highCableCurlNew"/);
  assert.equal(a.exerciseHistory(option.id).length,1);
  assert.equal(a.journal.lifts[row.id+':'+option.id],undefined);
  a.saveJournal(state => {
    state.lifts['rope-extension:straightPushdown'] = a.withSet([],D1,{weight:20,reps:12},'straightPushdown');
    state.lifts['arms-extension:barDown'] = a.withSet([],D1,{weight:30,reps:8},'barDown');
  });
  assert.equal(a.exerciseHistory('barDown')[0].sets.length,2);
  assert.equal(a.exerciseHistory('machinePreacher').length,0);
  assert.equal(a.journal.lifts['arms-curl:'+option.id][0].weight,25);
}

// Saved sets reconstruct distinct workout sessions, even with alternatives and old unknown records.
{
  const store = {};
  const a = boot(store);
  const pull = a.workoutsById.get('pull');
  a.saveJournal(state => {
    for (const row of pull.rows) {
      const option = row.variants[0];
      let records = [];
      for (let n = 0; n < row.sets; n++) records = a.withSet(records,D2,{weight:10,reps:8},option.id);
      state.lifts[row.id + ':' + option.id] = records;
    }
    state.lifts['incline-db:inclineDb'] = a.withSet([],D2,{weight:10,reps:8},'inclineDb');
    state.lifts['unknown:exercise'] = [{date:D2,weight:10,reps:8}];
  });
  const sessions = plain(a.workoutHistory());
  assert.equal(sessions.length,2);
  assert.equal(sessions.find(item=>item.workoutId==='pull').complete,true);
  assert.equal(sessions.find(item=>item.workoutId==='push').complete,false);
  assert.match(a.progressMarkup(), /היסטוריית אימונים/);
  assert.match(a.progressMarkup(), /Pull/);
  assert.deepEqual(plain(boot(store).workoutHistory()),sessions);
}

// Catalog choices can be selected and restored, even if not originally mapped to the row.
{
  const store = {};
  const a = boot(store);
  const french = a.rowsById.get('french');
  assert.ok(a.compatibleAlternatives(french, 'cableBar').some(entry => entry.id === 'lyingCableTriNew'));
  assert.ok(!a.compatibleAlternatives(french, 'cableBar').some(entry => entry.id === 'highCableCurlNew'));
  assert.ok(a.compatibleAlternatives(a.rowsById.get('crunch'), 'rope').some(entry => entry.id === 'seatedCableCrunchNew'));
  assert.equal(a.compatibleAlternatives(french, 'unknown').length, 0);
  assert.ok(a.rowsById.get('french').variants.some(option => option.id === 'lyingCableTriNew'));
  const restored = boot({[KEY]: JSON.stringify({version:1, choices:{french:'lyingCableTriNew'}})});
  assert.equal(restored.journal.choices.french, 'lyingCableTriNew');
  const row = a.rowsById.get('incline-curl');
  const choice = a.catalog.get('highCableCurlNew');
  assert.ok(a.compatibleAlternatives(row,'cableBar').some(entry => entry.id === choice.id));
  a.setReference(row.id);
  assert.match(a.catalogCard(choice), /data-adopt-option="highCableCurlNew"/);
  assert.ok(a.adoptCatalogOption(row,choice));
  assert.equal(a.adoptCatalogOption(row,a.catalog.get('lyingCableTriNew')),null);
  a.saveJournal(state => {
    state.choices[row.id] = choice.option.id;
    state.lifts[row.id+':'+choice.option.id] = a.withSet([],D2,{weight:10,reps:8},choice.option.id);
  });
  const reloaded = boot(store);
  assert.equal(reloaded.journal.choices[row.id],choice.option.id);
  assert.ok(reloaded.rowsById.get(row.id).variants.some(option => option.id === choice.option.id));
}

// 6. A pre-sets record (one weight per day) becomes set 1 when another set is added that day.
{
  const records = app.withSet([{date: D1, weight: 30, reps: 10}], D1, {weight: 35, reps: 8}, 'inclineDb');
  assert.deepEqual(plain(records), [{date: D1, weight: 35, reps: 8,
    sets: [{weight: 30, reps: 10}, {weight: 35, reps: 8}]}]);
}

// 7. Top set: same weight -> more reps wins; assisted machine -> less assistance wins.
{
  let r = app.withSet([], D1, {weight: 35, reps: 6}, 'inclineDb');
  r = app.withSet(r, D1, {weight: 35, reps: 8}, 'inclineDb');
  assert.equal(r[0].reps, 8);
  let a = app.withSet([], D1, {weight: 30, reps: 8}, 'assistPull');
  a = app.withSet(a, D1, {weight: 20, reps: 6}, 'assistPull');
  assert.equal(a[0].weight, 20);
}

// 8. Deleting sets: the record updates, and the last delete removes the day.
{
  let r = app.withSet([], D1, {weight: 40, reps: 8}, 'inclineDb');
  r = app.withSet(r, D1, {weight: 35, reps: 8}, 'inclineDb');
  r = app.withoutSet(r, D1, 0, 'inclineDb');
  assert.deepEqual(plain(r), [{date: D1, weight: 35, reps: 8, sets: [{weight: 35, reps: 8}]}]);
  assert.deepEqual(plain(app.withoutSet(r, D1, 0, 'inclineDb')), []);
}

// 9. Prefill: same set from last session, then today's last set once last session runs out.
{
  let r = app.withSet([], D1, {weight: 35, reps: 8}, 'inclineDb');
  r = app.withSet(r, D1, {weight: 32.5, reps: 7}, 'inclineDb');
  assert.deepEqual(plain(app.nextSetGuess(r, D2)), {weight: 35, reps: 8});
  r = app.withSet(r, D2, {weight: 36, reps: 8}, 'inclineDb');
  assert.deepEqual(plain(app.nextSetGuess(r, D2)), {weight: 32.5, reps: 7});
  r = app.withSet(r, D2, {weight: 33, reps: 7}, 'inclineDb');
  assert.deepEqual(plain(app.nextSetGuess(r, D2)), {weight: 33, reps: 7});
  assert.equal(app.nextSetGuess([], D2), undefined);
}

// 10. Normalizing: sets survive a reload, invalid sets are dropped, old records still load.
{
  const raw = {version: 1, lifts: {
    'incline-db:inclineDb': [{date: D1, weight: 99, reps: 1, sets: [{weight: 35, reps: 8}, {weight: -5, reps: 8}, null]}],
    'flat-smith:flatSmith': [{date: D1, weight: 60, reps: null}]
  }};
  const lifts = plain(app.normalizeJournal(raw).lifts);
  assert.deepEqual(lifts['incline-db:inclineDb'], [{date: D1, weight: 35, reps: 8, sets: [{weight: 35, reps: 8}]}]);
  assert.deepEqual(lifts['flat-smith:flatSmith'], [{date: D1, weight: 60, reps: null}]);
}

// 11. Rest: 6-8 rep exercises rest 2 minutes, higher-rep ones 90 seconds.
assert.equal(app.restSeconds(app.rowsById.get('incline-db')), 120);
assert.equal(app.restSeconds(app.rowsById.get('lateral')), 90);

// ---- Workout summary ----
const set = (weight, reps) => ({weight, reps});

// 12. Personal best: beats every earlier day; first session and ties are not records; assisted inverts.
{
  const r = [{date: D1, weight: 35, reps: 8}, {date: D2, weight: 35, reps: 9}];
  assert.equal(app.isPersonalBest(r, D2, 'inclineDb'), true);
  assert.equal(app.isPersonalBest([{date: D2, weight: 35, reps: 8}], D2, 'inclineDb'), false);
  assert.equal(app.isPersonalBest([{date: D1, weight: 35, reps: 8}, {date: D2, weight: 35, reps: 8}], D2, 'inclineDb'), false);
  assert.equal(app.isPersonalBest([{date: D1, weight: 30, reps: 8}, {date: D2, weight: 25, reps: 8}], D2, 'assistPull'), true);
  assert.equal(app.isPersonalBest(r, '2026-11-25', 'inclineDb'), false); // nothing logged that day
}

// 13. Volume sums weight x reps across variants, skips assisted lifts; previous session date per workout.
{
  const store = {};
  const a = boot(store);
  a.saveJournal(s => {
    s.lifts['incline-db:inclineDb'] = a.withSet(a.withSet([], D2, set(35, 8), 'inclineDb'), D2, set(30, 10), 'inclineDb');
    s.lifts['incline-db:inclineBarbell'] = a.withSet([], D2, set(60, 5), 'inclineBarbell');
    s.lifts['wide-pulldown:assistPull'] = a.withSet([], D2, set(30, 8), 'assistPull');
    s.lifts['flat-smith:flatSmith'] = a.withSet([], D1, set(50, 10), 'flatSmith');
  });
  assert.equal(a.sessionVolume(a.workoutsById.get('push'), D2), 35 * 8 + 30 * 10 + 60 * 5);
  assert.equal(a.sessionVolume(a.workoutsById.get('pull'), D2), 0);
  assert.equal(a.previousSessionDate(a.workoutsById.get('push'), D2), D1);
  assert.equal(a.previousSessionDate(a.workoutsById.get('push'), D1), undefined);
  assert.equal(a.rowSetsOn(a.rowsById.get('incline-db'), D2).length, 3);
}

// 14. Backup reminder: hidden with no data or a recent backup; shown when never or a week+ ago.
{
  const store = {};
  const a = boot(store);
  assert.equal(a.backupReminderMarkup(), '');
  a.saveJournal(s => { s.body = [{date: D1, weight: 80}]; });
  assert.match(a.backupReminderMarkup(), /עוד לא נשמר גיבוי/);
  const daysAgo = n => new Date(Date.parse(a.dateToday()) - n * 864e5).toISOString().slice(0, 10);
  store['my-workouts.last-backup.v1'] = daysAgo(6);
  assert.equal(a.backupReminderMarkup(), '');
  store['my-workouts.last-backup.v1'] = daysAgo(7);
  assert.match(a.backupReminderMarkup(), /לפני <bdi>7<\/bdi> ימים/);
}

console.log('journal checks passed');

// A busy machine can be skipped without losing the current exercise history.
{
  const app = boot({});
  const row = app.rowsById.get('fly');
  assert.equal(app.nextVariantIndex(row, row.variants[0]), 1);
  assert.equal(app.nextVariantIndex(row, row.variants.at(-1)), 0);
}

// Every exercise target has an anatomical diagram and specific regions.
{
  const app = boot({});
  for (const key of Object.keys(app.muscleProfiles)) {
    const profile = app.muscleMapProfile(key);
    assert.ok(profile && profile.groups.length, `Missing muscle map: ${key}`);
  }
  assert.ok(app.muscleMapProfile('upperChest').groups.includes('chest-upper'));
  assert.ok(app.muscleMapProfile('calfSeated').groups.includes('calves-soleus'));
  const library = {};
  vm.createContext(library);
  vm.runInContext(fs.readFileSync(`${__dirname}/body-muscles.umd.min.js`, 'utf8'), library);
  for (const key of Object.keys(app.muscleProfiles)) {
    const profile = app.muscleMapProfile(key);
    const muscles = profile.view === 'FRONT' ? library.BodyMuscles.FRONT_MUSCLES : library.BodyMuscles.BACK_MUSCLES;
    for (const group of profile.groups) {
      assert.ok(muscles.some(m => m.id === group || m.id === group + '-left' || m.id === group + '-right'), `Unknown diagram region: ${key}/${group}`);
    }
  }
}

// Newly added movements have two illustrations and a demonstration video.
{
  const app = boot({});
  for (const id of ['addedInclineFly','addedFrontRaise','addedConcentration','addedDeclineTri','addedSuperman','addedAbRoller','addedSplitSquat']) {
    assert.ok(app.extraExercises.some(option => option.id === id), `Missing exercise: ${id}`);
    assert.match(app.demoVideos[id], /^[\w-]{11}$/);
    const media = html.match(new RegExp(`<script[^>]+id="media-${id}"[^>]*>(.*?)</script>`));
    assert.equal(JSON.parse(media[1]).frames.length, 2);
  }
}
