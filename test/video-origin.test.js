import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../server/db.js';
import { eligibleVideo, inspectVideoOrigin, originVersion, videoQueue, videoReason } from '../server/video-origin.js';
import { libraryStatus, listPhotos } from '../server/catalog.js';
import { rebuildGroups } from '../server/groups.js';
import { analysisProgress } from '../frontend/progress.js';

const frames = { images: ['first','last'], times: [1,19] };
const facts = JSON.stringify({ selection: { purpose: 'memory' }, extraTopics: [] });
const row = { kind: 'video', duration: 20, visible: 0, topics: ['portraits'], facts, analysis_state: 'ready' };

test('the video queue parses only outstanding, eligible candidates', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  const calls = [];
  db.function('eligible_video', { deterministic: true }, (label, category, data) => {
    calls.push(label);
    return eligibleVideo(label, category, data);
  });
  db.exec("INSERT INTO sources(path) VALUES('lib')");
  const add = db.prepare(`INSERT INTO photos(source_id,path,name,kind,media_state,analysis_state,
    size,modified,private,duration,category,facts,label)
    VALUES(1,?,'x','video','ready','ready',1,1,0,20,'everyday',?,?)`);
  for (const label of ['checked', 'newer', 'deferred', 'private', 'manual', 'truncated', 'old'])
    add.run(label, facts, label);
  const save = db.prepare('INSERT INTO video_origin(photo,result,retry_at) VALUES(?,?,?)');
  save.run(1, JSON.stringify({ version: originVersion }), null);
  save.run(2, JSON.stringify({ version: originVersion + 1 }), null);
  save.run(3, null, Date.now() + 60000);
  save.run(7, JSON.stringify({ version: originVersion - 1 }), null);
  db.exec(`UPDATE photos SET manual_private=1 WHERE id=4;
    UPDATE photos SET manual_category='animals' WHERE id=5;
    UPDATE photos SET truncated=1 WHERE id=6`);
  const queue = videoQueue(db);
  assert.equal(queue.next().label, 'old');
  assert.deepEqual(calls.splice(0), ['old']);
  assert.equal(queue.next(7), undefined);
  assert.equal(queue.current(1), undefined);
  assert.equal(queue.current(3), undefined);
  assert.deepEqual(calls, []);
  db.exec('UPDATE video_origin SET retry_at=0 WHERE photo=3');
  assert.equal(queue.current(3).label, 'deferred');
  assert.deepEqual(calls, ['deferred']);
});

test('require both playback and physical display evidence over the clip', async () => {
  for (const [scene, evidence, reason] of [
    ['playback', 'display', 'playback'], ['playback','other',null],
    ['personal',null,null], ['uncertain',null,null], ['record',null,null],
    ['accident','empty',null],
  ]) {
    const origin = JSON.stringify(await inspectVideoOrigin(frames,20,async (topic, images) => {
      assert.equal(images, frames.images);
      if (topic === 'videoOrigin') return scene;
      assert.ok(evidence);
      return evidence;
    }));
    const p = { ...row, origin };
    assert.equal(videoReason(p),reason);
    if (scene === 'accident') assert.equal(videoReason({ ...p, topics:['everyday'] }), 'accidental');
    for (const override of [{visible:1}, {manual_category:'portraits'}, {label:'Video call'},
      {topics:['concerts']}, {topics:['documents']}, {facts:'{"selection":{"purpose":"record"}}'}])
      assert.equal(videoReason({...p,...override}), null);
  }
  const incomplete = await inspectVideoOrigin(frames,60,async () => 'playback');
  assert.equal(incomplete.evidence,null);
});

test('resume after restart and protect prior decisions on two connections', t => {
  const dir = mkdtempSync(join(tmpdir(), 'video-origin-'));
  const path = join(dir, 'db.sqlite');
  let db = openDatabase(path);
  const tab = openDatabase(path);
  t.after(() => { tab.close(); db.close(); rmSync(dir,{recursive:true,force:true}); });
  db.exec("INSERT INTO sources(path) VALUES('lib')");
  const add = db.prepare(`INSERT INTO photos(source_id,path,name,kind,media_state,analysis_state,
    size,modified,private,duration,category,score,facts,decision,favourite,personal)
    VALUES (1,?,'x','video','ready','ready',1,1,0,20,'portraits',8,?,?,?,?)`);
  for (const [id,decision,fav,personal] of [[1,null,0,null],[2,'keep',0,null],
    [3,'discard',0,null],[4,null,1,null],[5,null,0,'keep']]) add.run(String(id),facts,decision,fav,personal);
  const result = {scene:'playback', evidence:'display', times:frames.times};
  let queue = videoQueue(db);
  const first = queue.next();
  assert.equal(queue.commit(first,result),1);
  assert.equal(queue.commit(first,null),0);
  assert.equal(analysisProgress(libraryStatus(tab)).done,1);
  db.close();
  db = openDatabase(path);
  queue = videoQueue(db);
  assert.equal(libraryStatus(db).originPending,4);
  for (let i=0;i<4;i++) assert.equal(queue.commit(queue.next(),result),1);
  assert.equal(queue.next(),undefined);
  rebuildGroups(db);
  rebuildGroups(db);
  const review = listPhotos(tab,{scope:'review',reason:'utility'});
  assert.deepEqual(review.items.map(p => p.id),[1]);
  assert.equal(review.items[0].utilityReason,'playback');
  assert.equal(review.items[0].category,'screens');
  assert.equal(tab.prepare('SELECT score FROM photos WHERE id=1').get().score,8);
  tab.exec("UPDATE photos SET modified=2 WHERE id=1");
  const changed = queue.next();
  assert.equal(changed.id,1);
  tab.exec("UPDATE photos SET size=2 WHERE id=1");
  assert.equal(queue.commit(changed,result),0);
  assert.equal(queue.commit(queue.next(),null),1);
  assert.equal(libraryStatus(tab).originDeferred,1);
  assert.equal(queue.next(),undefined);
  tab.exec("DELETE FROM photos WHERE id=1");
  assert.equal(libraryStatus(db).originDeferred,0);
});

test('invalid timeline never reaches inference, including an unknown or audio-only tail', async () => {
  for (const [duration, times] of [[null,[0,2]], [0,[0,0]], [2,[0,3]], [2,[2,0]],
    [2,[NaN,2]], [2,[0,1]], [2,[0,1,2]], [2,[0,0]]]) {
    const r = await inspectVideoOrigin({images:frames.images,times},duration,assert.fail);
    assert.equal(r.scene,'insufficient');
    assert.equal(r.evidence,null);
  }
});

test('skip protected videos, resume after edits and cache only compatible exact copies', t => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  db.exec("INSERT INTO sources(path) VALUES('lib')");
  for (const path of ['a','b'])
    db.prepare(`INSERT INTO photos(source_id,path,name,kind,media_state,analysis_state,size,
      modified,private,duration,category,score,facts,digest)
      VALUES(1,?,'x','video','ready','ready',1,1,0,20,'portraits',8,?,'same')`).run(path,facts);
  const queue = videoQueue(db);
  const first = queue.next();
  const result = {version:1,scene:'playback',evidence:'display',model:'v',times:frames.times};
  db.exec('UPDATE photos SET manual_private=1');
  assert.equal(queue.commit(first,result),0);
  assert.equal(queue.next(),undefined);
  assert.equal(libraryStatus(db).originSkipped,2);
  db.exec('UPDATE photos SET manual_private=0');
  db.prepare('INSERT INTO video_origin VALUES(?,?,NULL)').run(first.id,'{"version":0}');
  assert.equal(queue.commit(queue.next(), result),1);
  const second = queue.next();
  assert.deepEqual(queue.cached(second,'v'),result);
  assert.ok(!queue.cached(second,'other'));
  assert.ok(!queue.cached({...second,duration:5},'v'));
  assert.equal(queue.commit(second,null),1);
  const stats = libraryStatus(db);
  assert.equal(analysisProgress(stats).percent,50);
  assert.equal(analysisProgress(stats).label,'Видео отложены');
  assert.equal(analysisProgress({...stats,originPending:1,originDeferred:0,checkingVideos:true,
    indexActive:true,scanning:true}).label,'Проверка видео');
});
