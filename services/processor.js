const fs = require('fs');
const path = require('path');
const { Document, Paragraph, Packer } = require('docx');
const supabase = require('./supabase');
const drive = require('./drive');
const openai = require('./openai');
const email = require('./email');

async function updateAssessment(id, fields) {
  const { error } = await supabase.from('assessments').update(fields).eq('id', id);
  if (error) throw error;
}

async function processAssessment(assessmentId, videoPath) {
  await updateAssessment(assessmentId, { status: 'processing' });
  try {
    const { data: assessment } = await supabase
      .from('assessments')
      .select('*, students(name, email, mentor_id, mentors(name, email, id, dashboard_token)), ai_reviews(content)')
      .eq('id', assessmentId)
      .single();

    const student = assessment.students;
    const mentor = student.mentors;
    const baseName = `Mentoring Round ${assessment.round}. ${student.name}`;

    // Step 1: Create Drive folder (skip if already done)
    let folderId = assessment.drive_folder_id;
    let folderUrl = assessment.drive_folder_url;
    if (!folderId) {
      const result = await drive.getStudentMentoringFolder(student.name);
      folderId = result.folderId;
      folderUrl = result.folderUrl;
      await updateAssessment(assessmentId, { drive_folder_id: folderId, drive_folder_url: folderUrl });
    }

    // Step 2: Upload video (skip if already done)
    let videoDriveUrl = assessment.video_drive_url;
    if (!videoDriveUrl && videoPath && fs.existsSync(videoPath)) {
      videoDriveUrl = await drive.uploadFile(videoPath, folderId, `${baseName}. Recording${path.extname(videoPath) || '.mp4'}`);
      await updateAssessment(assessmentId, { video_drive_url: videoDriveUrl });
    }

    // Step 3+4: Extract audio + transcribe (skip if transcript already saved)
    let transcript = assessment.transcript;
    const audioPath = videoPath ? videoPath + '.mp3' : null;
    if (!transcript) {
      if (videoPath && fs.existsSync(videoPath)) {
        await openai.extractAudio(videoPath, audioPath);
      }
      if (audioPath && fs.existsSync(audioPath)) {
        transcript = await openai.transcribe(audioPath);
        await updateAssessment(assessmentId, { transcript });
      }
    }

    // Cleanup local files
    for (const p of [audioPath, videoPath]) {
      if (p) try { fs.unlinkSync(p); } catch {}
    }

    // Step 5: Upload transcript docx (skip if a retry of this same submission already uploaded it)
    const transcriptName = `${baseName}. Transcript.docx`;
    if (transcript && !(await drive.uploadedSince(folderId, transcriptName, assessment.submitted_at))) {
      const doc = new Document({
        sections: [{
          children: [
            new Paragraph({ text: `${baseName}. Transcript`, heading: 'Heading1' }),
            ...transcript.split('\n').map(line => new Paragraph({ text: line })),
          ],
        }],
      });
      const docBuffer = await Packer.toBuffer(doc);
      await drive.uploadBuffer(
        docBuffer, folderId, transcriptName,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
    }

    // Step 6: Generate AI review (skip if already exists)
    if (!assessment.ai_reviews?.length) {
      const aiContent = await openai.generateAiReview(assessment, transcript || '');
      await supabase.from('ai_reviews').insert({ assessment_id: assessmentId, content: aiContent });
    }

    // Step 7: Send mentor notification
    await email.sendMentorNotification({
      mentorEmail: mentor.email,
      mentorName: mentor.name,
      mentorId: mentor.id,
      studentName: student.name,
      roundNum: assessment.round,
      videoDriveUrl: videoDriveUrl || '',
      assessmentId,
      mentorToken: assessment.mentor_token || '',
      dashboardToken: mentor.dashboard_token || '',
    });

    // Step 8: Send student confirmation
    if (student.email) {
      await email.sendStudentConfirmation({
        studentEmail: student.email,
        studentName: student.name,
        roundNum: assessment.round,
        driveFolderUrl: folderUrl,
      });
    }

    // Step 9: Mark complete
    await updateAssessment(assessmentId, { status: 'complete', error_message: null });
  } catch (err) {
    await supabase
      .from('assessments')
      .update({ status: 'error', error_message: err.message })
      .eq('id', assessmentId);
    // Alert coordinator
    try {
      const { data: a } = await supabase
        .from('assessments')
        .select('round, students(name)')
        .eq('id', assessmentId)
        .single();
      await email.sendAdminErrorAlert({
        assessmentId,
        studentName: a?.students?.name || 'Unknown',
        roundNum: a?.round || '?',
        errorMessage: err.message,
      });
    } catch {}
    throw err;
  }
}

// Email the coordinator when a step after the recording fails, then rethrow
async function alertOnFailure(assessmentId, step, action, work) {
  try {
    return await work();
  } catch (err) {
    try {
      const { data: a } = await supabase.from('assessments').select('round, students(name)').eq('id', assessmentId).single();
      await email.sendAdminErrorAlert({
        assessmentId,
        studentName: a?.students?.name || 'Unknown',
        roundNum: a?.round || '?',
        errorMessage: err.message,
        step,
        action,
      });
    } catch {}
    throw err;
  }
}

function generateAndSendPdf(assessmentId) {
  return alertOnFailure(assessmentId, 'Assessment PDF', 'The mentor\'s answers are saved. Ask the mentor to submit their assessment again to retry.', () => buildAndSendPdf(assessmentId));
}

async function buildAndSendPdf(assessmentId) {
  const { data: assessment } = await supabase
    .from('assessments')
    .select('*, students(name, email, mentor_id, mentors(name, email)), mentor_feedback(feedback_text, mentor_ratings)')
    .eq('id', assessmentId)
    .single();

  const student = assessment.students;
  const mentor = student.mentors;
  const feedback = assessment.mentor_feedback?.[0];
  const baseName = `Mentoring Round ${assessment.round}. ${student.name}`;

  const { generatePdf } = require('./pdf');
  const pdfBuffer = await generatePdf({
    assessment,
    studentName: student.name,
    mentorName: mentor.name,
    feedbackText: feedback?.feedback_text || {},
    mentorRatings: feedback?.mentor_ratings || {},
  });

  const pdfDriveUrl = await drive.uploadBuffer(
    pdfBuffer,
    assessment.drive_folder_id,
    `${baseName}. Assessment.pdf`,
    'application/pdf'
  );

  await updateAssessment(assessmentId, { pdf_drive_url: pdfDriveUrl });

  // Submissions from before post-meeting reflections existed have no student token yet
  let studentToken = assessment.student_token;
  if (!studentToken) {
    studentToken = require('crypto').randomUUID();
    await updateAssessment(assessmentId, { student_token: studentToken });
  }

  await email.sendCompletionNotification({
    mentorEmail: mentor.email,
    mentorName: mentor.name,
    studentEmail: student.email || '',
    studentName: student.name,
    roundNum: assessment.round,
    pdfDriveUrl,
    assessmentId,
    studentToken,
  });

  return pdfDriveUrl;
}

function savePostReflection(assessmentId) {
  return alertOnFailure(assessmentId, 'Post-Meeting Reflection', 'The student\'s answers are saved. Ask the student to submit the reflection again to retry.', () => buildPostReflection(assessmentId));
}

async function buildPostReflection(assessmentId) {
  const { data: assessment } = await supabase
    .from('assessments')
    .select('*, students(name, mentors(name, email))')
    .eq('id', assessmentId)
    .single();

  const student = assessment.students;
  const mentor = student.mentors;

  const { generatePostReflectionPdf } = require('./pdf');
  const pdfBuffer = await generatePostReflectionPdf({
    studentName: student.name,
    mentorName: mentor.name,
    round: assessment.round,
    submittedAt: assessment.post_reflections_submitted_at,
    answers: assessment.post_reflections || {},
  });

  const pdfDriveUrl = await drive.uploadBuffer(
    pdfBuffer,
    assessment.drive_folder_id,
    `Mentoring Round ${assessment.round}. ${student.name}. Post-Meeting Reflection.pdf`,
    'application/pdf'
  );

  await email.sendPostReflectionNotification({
    mentorEmail: mentor.email,
    mentorName: mentor.name,
    studentName: student.name,
    roundNum: assessment.round,
    pdfDriveUrl,
  });

  return pdfDriveUrl;
}

module.exports = { processAssessment, generateAndSendPdf, savePostReflection };
