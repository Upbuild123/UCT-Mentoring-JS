const request = require('supertest');
const crypto = require('crypto');
const fs = require('fs');

jest.mock('../services/supabase', () => {
  const chain = {
    from: jest.fn(() => chain),
    select: jest.fn(() => chain),
    eq: jest.fn(() => chain),
    insert: jest.fn(() => chain),
    delete: jest.fn(() => chain),
    maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
    single: jest.fn().mockResolvedValue({ data: { id: 101 }, error: null }),
  };
  return chain;
});

jest.mock('../services/processor', () => ({
  processAssessment: jest.fn().mockResolvedValue(),
  generateAndSendPdf: jest.fn(),
  savePostReflection: jest.fn(),
}));

const { processAssessment } = require('../services/processor');
const app = require('../server');

const CHUNK = 16 * 1024 * 1024;
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');

test('a recording sent in chunks is reassembled byte for byte', async () => {
  const original = crypto.randomBytes(40 * 1024 * 1024);
  const uploadId = crypto.randomUUID();
  const count = Math.ceil(original.length / CHUNK);

  for (let i = 0; i < count; i++) {
    const res = await request(app)
      .post(`/api/assessments/upload-chunk?upload_id=${uploadId}&index=${i}`)
      .set('Content-Type', 'application/octet-stream')
      .send(original.subarray(i * CHUNK, (i + 1) * CHUNK));
    expect(res.status).toBe(200);
  }

  const res = await request(app)
    .post('/api/assessments/submit')
    .field('student_id', '1')
    .field('round', '1')
    .field('competency_ratings', '{}')
    .field('reflections', '{}')
    .field('upload_id', uploadId)
    .field('chunk_count', String(count))
    .field('file_name', 'Session.MP4');
  expect(res.status).toBe(200);

  const videoPath = processAssessment.mock.calls[0][1];
  expect(videoPath.endsWith('.mp4')).toBe(true);
  expect(sha(fs.readFileSync(videoPath))).toBe(sha(original));
  expect(fs.existsSync(`uploads/chunks/${uploadId}`)).toBe(false);
  fs.unlinkSync(videoPath);
}, 60000);

test('a submission with a missing chunk is refused', async () => {
  const uploadId = crypto.randomUUID();
  await request(app)
    .post(`/api/assessments/upload-chunk?upload_id=${uploadId}&index=0`)
    .set('Content-Type', 'application/octet-stream')
    .send(Buffer.from('part one'));
  const res = await request(app)
    .post('/api/assessments/submit')
    .field('student_id', '1').field('round', '1')
    .field('competency_ratings', '{}').field('reflections', '{}')
    .field('upload_id', uploadId).field('chunk_count', '2').field('file_name', 'a.mp4');
  expect(res.status).toBe(400);
  fs.rmSync(`uploads/chunks/${uploadId}`, { recursive: true, force: true });
});

test('chunk uploads reject unsafe upload ids', async () => {
  const res = await request(app)
    .post('/api/assessments/upload-chunk?upload_id=../../etc&index=0')
    .set('Content-Type', 'application/octet-stream')
    .send(Buffer.from('x'));
  expect(res.status).toBe(400);
});
