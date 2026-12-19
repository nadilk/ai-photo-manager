import test from 'node:test';
import assert from 'node:assert/strict';
import { blockedMoments, reviewLens } from '../server/video-quality.js';
import { openDatabase, setSetting } from '../server/db.js';
import { upgradeObservations } from '../server/upgrade-observations.js';
import { refineTopics, commitTopicReview } from '../server/topic-review.js';

const frames = { images: ['a', 'b', 'c', 'd'], times: [0.1, 1.2, 2.3, 3.4] };
const verify = async (images) =>
  images.length > 1 || ['b', 'd'].includes(images[0]) ? 'blocked' : 'clear';

test('a lens warning needs two isolated confirmations at different times', async () => {
  assert.deepEqual(await blockedMoments(frames, verify), [1.2, 3.4]);
  assert.deepEqual(await blockedMoments({ ...frames, times: [0, 1, 2, 1] }, verify), []);
  assert.deepEqual(
    await blockedMoments(frames, async (images) =>
      images.length > 1 || images[0] === 'a' ? 'blocked' : 'clear',
    ),
    [],
  );
  let calls = 0;
  assert.deepEqual(
    await blockedMoments(frames, () => {
      calls++;
      return 'clear';
    }),
    [],
  );
  assert.equal(calls, 1);
  assert.deepEqual(await blockedMoments({ images: ['a'], times: [1] }, assert.fail), []);
});

test('lens checks skip private footage and reuse samples without penalizing the clip', async (t) => {
  const db = openDatabase(':memory:');
  t.after(() => db.close());
  setSetting(db, 'catalogRules', '9');
  db.exec(`INSERT INTO sources(path) VALUES('library');
    INSERT INTO photos(source_id,path,name,kind,size,modified,media_state,analysis_state,
      label,category,topics,facts,private,decision,personal,score)
    SELECT 1,key,key,value,1,2,'ready','ready','Селфи','portraits','["portraits"]',
      '{"observedTopics":["portraits"],"extraTopics":[],"topicChecks":{"together":"unconfirmed"},"observedIssues":["blur"],"issues":["blur"],"sampleTimes":[0.1,1.2,2.3,3.4]}',
      key=2,'keep','keep',7 FROM json_each('["video","photo","video","video"]');
    UPDATE photos SET facts=json_set(facts,'$.issues',json('[]')) WHERE id=4`);
  upgradeObservations(db);
  const queued = db.prepare("SELECT * FROM photos WHERE analysis_state='retry'").all();
  assert.deepEqual(
    queued.map((r) => r.id),
    [1],
  );
  const [row] = queued;
  const ready = await refineTopics(row, assert.fail);
  const reviewed = await reviewLens(row, ready, async () => frames, verify);
  assert.equal(commitTopicReview(db, row, reviewed), 1);
  const current = db.prepare('SELECT * FROM photos WHERE id=1').get();
  const facts = JSON.parse(current.facts);
  assert.deepEqual(facts.lensCheck.blockedAt, [1.2, 3.4]);
  assert.deepEqual(facts.sampleTimes, frames.times);
  assert.deepEqual(facts.observedIssues, ['blur']);
  assert.deepEqual(facts.issues, ['blur', 'obstruction']);
  assert.equal(current.personal, 'keep');
  assert.equal(current.decision, 'keep');
  assert.equal(current.score, 7);
  assert.equal(current.suggested, 0);
  assert.equal(await reviewLens(current, current, assert.fail, assert.fail), current);
});
