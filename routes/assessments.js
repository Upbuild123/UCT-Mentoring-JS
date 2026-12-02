const express = require('express');
const router = express.Router();
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const supabase = require('../services/supabase');
const { processAssessment } = require('../services/processor');
const { isAdmin, requireAdmin } = require('./admin');
const { POST_REFLECTION_QUESTIONS } = require('../shared/competencies');

const upload = multer({
  dest: 'uploads/',
  limits: { fileSize: 5 * 1024 * 1024 * 1024 },
});

// Recordings arrive in chunks: Railway cuts off any single request after 5 minutes,
// which a large file on a slow connection can exceed. Chunks are joined on submit.
const CHUNK_DIR = path.join('uploads', 'chunks');
const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CHUNKS = 400;

function chunkFolder(uploadId) {
  if (!UPLOAD_ID.test(uploadId || '')) return null;
  return path.join(CHUNK_DIR, uploadId.toLowerCase());
}

async function assembleChunks(uploadId, count, fileName) {
  const folder = chunkFolder(uploadId);
  const total = parseInt(count);
  if (!folder || !(total > 0 && total <= MAX_CHUNKS)) throw Object.assign(new Error('Invalid upload.'), { status: 400 });
  for (let i = 0; i < total; i++) {
    if (!fs.existsSync(path.join(folder, String(i)))) {
      throw Object.assign(new Error('Part of the recording is missing. Please try submitting again.'), { status: 400 });
    }
  }
  const ext = path.extname(fileName || '').toLowerCase().replace(/[^.a-z0-9]/g, '');
  const target = path.join('uploads', `${uploadId.toLowerCase()}${ext}`);
  const out = fs.createWriteStream(target);
  for (let i = 0; i < total; i++) {
    await new Promise((resolve, reject) => {
      const input = fs.createReadStream(path.join(folder, String(i)));
      input.on('error', reject);
      input.on('end', resolve);
      input.pipe(out, { end: false });
    });
  }
  await new Promise((resolve, reject) => { out.on('error', reject); out.end(resolve); });
  fs.rmSync(folder, { recursive: true, force: true });
  return { path: target, size: fs.statSync(target).size };
}

// Remove chunks from uploads that were abandoned more than 12 hours ago
setInterval(() => {
  if (!fs.existsSync(CHUNK_DIR)) return;
  for (const name of fs.readdirSync(CHUNK_DIR)) {
    const folder = path.join(CHUNK_DIR, name);
    try {
      if (Date.now() - fs.statSync(folder).mtimeMs > 12 * 60 * 60 * 1000) fs.rmSync(folder, { recursive: true, force: true });
    } catch {}
  }
}, 60 * 60 * 1000).unref();

router.post('/upload-chunk', express.raw({ type: '*/*', limit: '20mb' }), (req, res) => {
  const folder = chunkFolder(req.query.upload_id);
  const index = parseInt(req.query.index);
  if (!folder || !(index >= 0 && index < MAX_CHUNKS) || !req.body?.length) return res.status(400).json({ error: 'Invalid chunk.' });
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, String(index)), req.body);
  res.json({ received: index });
});

async function requireMentorAccess(req, res, next) {
  if (isAdmin(req)) return next();
  const token = req.query.token;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  const { data } = await supabase.from('assessments').select('mentor_token').eq('id', req.params.id).single();
  if (!data || data.mentor_token !== token) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

async function requireStudentAccess(req, res, next) {
  const token = req.query.token;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  const { data } = await supabase.from('assessments').select('student_token').eq('id', req.params.id).single();
  if (!data || !data.student_token || data.student_token !== token) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

async function requireDashboardAccess(req, res, next) {
  if (isAdmin(req)) return next();
  const token = req.query.token;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  const { data } = await supabase.from('mentors').select('dashboard_token').eq('id', req.params.mentor_id).single();
  if (!data || data.dashboard_token !== token) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

router.get('/check-duplicate', async (req, res, next) => {
  try {
    const { student_id, round } = req.query;
    const { data, error } = await supabase
      .from('assessments')
      .select('id')
      .eq('student_id', student_id)
      .eq('round', round)
      .maybeSingle();
    if (error) throw error;
    res.json({ exists: !!data });
  } catch (err) {
    next(err);
  }
});

// Log each upload's start and how it ended, so an upload cut off partway leaves a trace
function logUpload(req, res, next) {
  const mb = bytes => (bytes / 1024 / 1024).toFixed(1);
  const expected = Number(req.headers['content-length'] || 0);
  const startBytes = req.socket.bytesRead;
  const started = Date.now();
  let finished = false;
  console.log(`Upload started: ${mb(expected)} MB expected`);
  res.on('finish', () => {
    finished = true;
    console.log(`Upload finished: status ${res.statusCode}, ${mb(expected)} MB in ${Math.round((Date.now() - started) / 1000)}s`);
  });
  req.on('close', () => {
    if (finished || req.complete) return;
    const received = req.socket.bytesRead - startBytes;
    console.log(`Upload cut off: ${mb(received)} of ${mb(expected)} MB received after ${Math.round((Date.now() - started) / 1000)}s`);
  });
  next();
}

// The student saw an error on screen; tell the coordinator so nobody is left stuck
async function alertSubmitFailure(body, err) {
  try {
    const { data: student } = await supabase.from('students').select('name').eq('id', parseInt(body?.student_id)).maybeSingle();
    await require('../services/email').sendAdminErrorAlert({
      assessmentId: '-',
      studentName: student?.name || `student ${body?.student_id || '?'}`,
      roundNum: body?.round || '?',
      errorMessage: err.message,
      step: 'Recording submission',
      action: 'The student saw an error and needs to submit again. Check the Railway logs if it keeps failing.',
    });
  } catch {}
}

router.post('/submit', logUpload, upload.single('video'), async (req, res, next) => {
  let assembled = null;
  try {
    const { student_id, round, competency_ratings, reflections, upload_id, chunk_count, file_name } = req.body;
    // The recording either came in chunks (the submission page) or as one file (older clients)
    if (upload_id) assembled = await assembleChunks(upload_id, chunk_count, file_name);
    const size = assembled ? assembled.size : req.file ? req.file.size : 0;
    console.log(`Upload received: student ${student_id}, round ${round}, ${(size / 1024 / 1024).toFixed(1)} MB${assembled ? ` from ${chunk_count} chunks` : ''}`);
    const mentor_token = crypto.randomUUID();

    const { data: existing } = await supabase
      .from('assessments')
      .select('id')
      .eq('student_id', parseInt(student_id))
      .eq('round', parseInt(round))
      .maybeSingle();

    if (existing) {
      await supabase.from('ai_reviews').delete().eq('assessment_id', existing.id);
      await supabase.from('icf_forms').delete().eq('assessment_id', existing.id);
      await supabase.from('mentor_feedback').delete().eq('assessment_id', existing.id);
      await supabase.from('assessments').delete().eq('id', existing.id);
    }

    const { data, error } = await supabase
      .from('assessments')
      .insert({
        student_id: parseInt(student_id),
        round: parseInt(round),
        competency_ratings: JSON.parse(competency_ratings),
        reflections: JSON.parse(reflections),
        status: 'submitted',
        mentor_token,
        student_token: crypto.randomUUID(),
      })
      .select()
      .single();
    if (error) throw error;

    // Keep the original extension so the Drive copy is saved as .mp4 / .mp3 / etc.
    let videoPath = assembled ? assembled.path : req.file ? req.file.path : null;
    const ext = req.file ? path.extname(req.file.originalname).toLowerCase() : '';
    if (req.file && ext) {
      fs.renameSync(videoPath, videoPath + ext);
      videoPath += ext;
    }
    processAssessment(data.id, videoPath).catch(err =>
      console.error(`Processing failed for assessment ${data.id}:`, err)
    );

    res.json({ assessment_id: data.id });
  } catch (err) {
    // A failed submission is not processed, so don't leave its upload on disk
    if (req.file) fs.unlink(req.file.path, () => {});
    if (assembled) fs.unlink(assembled.path, () => {});
    alertSubmitFailure(req.body, err);
    next(err);
  }
});

router.get('/all', requireAdmin, async (req, res, next) => {
  try {
    const { data, error } = await supabase
      .from('assessments')
      .select(`*, students(name, mentor_id, mentors(name))`)
      .order('submitted_at', { ascending: false });
    if (error) throw error;
    const mapped = data.map(a => ({
      ...a,
      student_name: a.students?.name,
      mentor_name: a.students?.mentors?.name,
    }));
    res.json(mapped);
  } catch (err) {
    next(err);
  }
});

router.get('/by-mentor/:mentor_id', requireDashboardAccess, async (req, res, next) => {
  try {
    const { data, error } = await supabase
      .from('assessments')
      .select(`*, students!inner(name, mentor_id), icf_forms(status)`)
      .eq('students.mentor_id', req.params.mentor_id)
      .order('submitted_at', { ascending: false });
    if (error) throw error;
    res.json(data.map(a => ({ ...a, student_name: a.students?.name })));
  } catch (err) {
    next(err);
  }
});

router.get('/:id/status', async (req, res, next) => {
  try {
    const { data, error } = await supabase
      .from('assessments')
      .select('status, error_message')
      .eq('id', req.params.id)
      .single();
    if (error) throw error;
    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requireMentorAccess, async (req, res, next) => {
  try {
    const { data, error } = await supabase
      .from('assessments')
      .select(`*, students(name, email, mentor_id, mentors(name, email)), ai_reviews(content), mentor_feedback(feedback_text, mentor_ratings)`)
      .eq('id', req.params.id)
      .single();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'Not found' });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/mentor-feedback', requireMentorAccess, async (req, res, next) => {
  try {
    const { feedback_text, mentor_ratings } = req.body;
    const { error: delErr } = await supabase
      .from('mentor_feedback')
      .delete()
      .eq('assessment_id', req.params.id);
    if (delErr) throw delErr;

    const { error } = await supabase
      .from('mentor_feedback')
      .insert({ assessment_id: parseInt(req.params.id), feedback_text, mentor_ratings });
    if (error) throw error;

    const { generateAndSendPdf } = require('../services/processor');
    generateAndSendPdf(parseInt(req.params.id)).catch(err =>
      console.error(`PDF generation failed for assessment ${req.params.id}:`, err)
    );
    require('../services/icf').generateIcfDraft(parseInt(req.params.id)).catch(err =>
      console.error(`ICF draft failed for assessment ${req.params.id}:`, err)
    );

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/post-reflection', requireStudentAccess, async (req, res, next) => {
  try {
    const { data, error } = await supabase
      .from('assessments')
      .select('round, post_reflections, students(name)')
      .eq('id', req.params.id)
      .single();
    if (error) throw error;
    res.json({
      student_name: data.students?.name,
      round: data.round,
      questions: POST_REFLECTION_QUESTIONS,
      answers: data.post_reflections || {},
    });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/post-reflection', requireStudentAccess, async (req, res, next) => {
  try {
    const answers = {};
    for (const q of POST_REFLECTION_QUESTIONS) {
      const a = String(req.body.answers?.[q] || '').trim();
      if (!a) return res.status(400).json({ error: `Please answer: ${q}` });
      answers[q] = a;
    }
    const { error } = await supabase
      .from('assessments')
      .update({ post_reflections: answers, post_reflections_submitted_at: new Date().toISOString() })
      .eq('id', req.params.id);
    if (error) throw error;

    const { savePostReflection } = require('../services/processor');
    savePostReflection(parseInt(req.params.id)).catch(err =>
      console.error(`Saving post-meeting reflection failed for assessment ${req.params.id}:`, err)
    );

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/retry', requireAdmin, async (req, res, next) => {
  try {
    const { data, error } = await supabase
      .from('assessments')
      .select('*')
      .eq('id', req.params.id)
      .single();
    if (error) throw error;

    await supabase
      .from('assessments')
      .update({ status: 'submitted', error_message: null })
      .eq('id', req.params.id);

    processAssessment(data.id, null).catch(err =>
      console.error(`Retry failed for assessment ${data.id}:`, err)
    );

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/regenerate-ai-review', requireAdmin, async (req, res, next) => {
  try {
    const { data, error } = await supabase
      .from('assessments')
      .select(`*, students(name)`)
      .eq('id', req.params.id)
      .single();
    if (error) throw error;

    const { generateAiReview } = require('../services/openai');
    const content = await generateAiReview(data, data.transcript);

    await supabase.from('ai_reviews').insert({ assessment_id: data.id, content });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.delete('/:id', requireAdmin, async (req, res, next) => {
  try {
    // Child rows reference the assessment without ON DELETE CASCADE, so remove them first
    for (const table of ['mentor_feedback', 'ai_reviews', 'icf_forms']) {
      const { error } = await supabase.from(table).delete().eq('assessment_id', req.params.id);
      if (error) throw error;
    }
    const { error } = await supabase.from('assessments').delete().eq('id', req.params.id);
    if (error) throw error;
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

router.get('/:id/transcript/docx', requireMentorAccess, async (req, res, next) => {
  try {
    const { data, error } = await supabase
      .from('assessments')
      .select(`transcript, round, students(name)`)
      .eq('id', req.params.id)
      .single();
    if (error) throw error;

    const { Document, Paragraph, Packer } = require('docx');
    const doc = new Document({
      sections: [{
        children: [
          new Paragraph({ text: `${data.students.name} — Round ${data.round}`, heading: 'Heading1' }),
          ...(data.transcript || '').split('\n').map(line => new Paragraph({ text: line })),
        ],
      }],
    });
    const buffer = await Packer.toBuffer(doc);
    const filename = `Mentoring Round ${data.round}. ${data.students.name}. Transcript.docx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

router.get('/:id/ai-review/docx', requireMentorAccess, async (req, res, next) => {
  try {
    const { data, error } = await supabase
      .from('assessments')
      .select(`round, students(name), ai_reviews(content)`)
      .eq('id', req.params.id)
      .single();
    if (error) throw error;

    const content = data.ai_reviews?.[0]?.content || '';
    const { Document, Paragraph, Packer } = require('docx');
    const doc = new Document({
      sections: [{
        children: [
          new Paragraph({ text: `${data.students.name} — Round ${data.round} AI Review`, heading: 'Heading1' }),
          ...(content).split('\n').map(line => new Paragraph({ text: line })),
        ],
      }],
    });
    const buffer = await Packer.toBuffer(doc);
    const filename = `Mentoring Round ${data.round}. ${data.students.name}. AI Review.docx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
