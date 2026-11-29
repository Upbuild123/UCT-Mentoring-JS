const RATING_OPTIONS = ['-- select --', '1. Not Demonstrated', '2. Emerging', '3. Competent', '4. Exceptional'];
const COMPETENCIES = [
  { name: 'Know Yourself', category: 'Meta-Skills', description: 'Uses self-knowledge and self-work to help the client discover who they are.' },
  { name: 'Experiment and Learn', category: 'Meta-Skills', description: 'Holds an experimental mindset, interacts with the client in new ways, and takes risks for the sake of the client.' },
  { name: 'Serve Not Fix', category: 'Meta-Skills', description: 'Focuses on coaching the whole person and their whole life, not the problem or issue; explores what it means to serve this client; avoids being an expert and advice-giver.' },
  { name: 'Call on the Creative', category: 'Meta-Skills', description: 'Accesses and coaches from the Creative Level of Consciousness to help the client access and live from their Creative Consciousness.' },
  { name: '10/80/10 Structure', category: 'Skills', description: 'Structures the session with an opening, extended exploration, and closing, making space for the client’s presenting, deeper, and transformational agendas.' },
  { name: 'Establishes and Maintains Agreements', category: 'Skills', description: 'Partners with the client to clarify the session topic, desired outcome, and why it matters, then keeps the conversation connected to those agreements.' },
  { name: 'Cultivates Trust and Safety', category: 'Skills', description: 'Partners with the client to create a safe, supportive environment that allows the client to share freely. Maintains a relationship of mutual respect and trust.' },
  { name: 'Maintains Presence', category: 'Skills', description: 'Stays fully present with the client, remaining open, flexible, grounded, and confident as the conversation unfolds.' },
  { name: 'Listens Actively', category: 'Skills', description: 'Listens without judgment to the client’s words, emotions, and underlying meaning to understand what the client is communicating.' },
  { name: 'Evokes Awareness', category: 'Skills', description: 'Facilitates client insight and learning by using skills such as powerful questions, silence, metaphor, values, and visioning.' },
  { name: 'Facilitates Client Growth', category: 'Skills', description: 'Partners with the client to transform learning and insight into action. Promotes client autonomy in the coaching process.' },
];
const REFLECTION_QUESTIONS = [
  { q: 'Strengths: What skills did you demonstrate proficiently?', required: true },
  { q: 'Development areas: What areas do you believe you have opportunities for improvement or growth?', required: true },
  { q: 'Style: What are you learning about your style as a coach?', required: true },
  { q: 'Questions you have about this session or coaching in general', required: false },
  { q: 'If your session is longer than 30 mins, which portion should your mentor listen to?', required: false, oneLine: true },
];

const DRAFT_KEY = 'submission_draft';

function saveDraft() {
  const draft = {
    studentId: document.getElementById('student-select').value,
    round: document.querySelector('input[name=round]:checked')?.value || null,
    ratings: {},
    reflections: {},
  };
  for (const sel of document.querySelectorAll('.competency-select')) {
    draft.ratings[sel.dataset.competency] = sel.value;
  }
  for (const ta of document.querySelectorAll('.reflection-textarea')) {
    draft.reflections[ta.dataset.question] = ta.value;
  }
  localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
}

function restoreDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    if (!draft) return;
    if (draft.studentId) document.getElementById('student-select').value = draft.studentId;
    if (draft.round) {
      const radio = document.querySelector(`input[name=round][value="${draft.round}"]`);
      if (radio) radio.checked = true;
    }
    for (const sel of document.querySelectorAll('.competency-select')) {
      if (draft.ratings[sel.dataset.competency]) sel.value = draft.ratings[sel.dataset.competency];
    }
    for (const ta of document.querySelectorAll('.reflection-textarea')) {
      if (draft.reflections[ta.dataset.question] !== undefined) ta.value = draft.reflections[ta.dataset.question];
    }
    checkDuplicate();
  } catch {}
}

async function init() {
  const students = await apiFetch('/api/students');
  const sel = document.getElementById('student-select');
  for (const s of students) {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = s.name;
    sel.appendChild(opt);
  }

  for (const cat of ['Meta-Skills', 'Skills']) {
    const container = document.getElementById(cat === 'Meta-Skills' ? 'meta-skills-ratings' : 'skills-ratings');
    for (const comp of COMPETENCIES.filter(c => c.category === cat)) {
      const div = document.createElement('div');
      div.className = 'form-group';
      const label = document.createElement('label');
      label.setAttribute('for', `rating-${comp.name}`);
      const nameSpan = document.createElement('span');
      nameSpan.textContent = comp.name;
      const req = document.createElement('span');
      req.textContent = ' *';
      req.className = 'required-mark';
      label.appendChild(nameSpan);
      label.appendChild(req);
      const desc = document.createElement('p');
      desc.className = 'field-hint';
      desc.textContent = comp.description;
      const select = document.createElement('select');
      select.id = `rating-${comp.name}`;
      select.dataset.competency = comp.name;
      select.className = 'competency-select';
      for (const opt of RATING_OPTIONS) {
        const o = document.createElement('option');
        o.value = opt === '-- select --' ? '' : opt;
        o.textContent = opt;
        select.appendChild(o);
      }
      div.appendChild(label);
      div.appendChild(desc);
      div.appendChild(select);
      container.appendChild(div);
    }
  }

  // Attach autosave to student/round inputs (competency and reflection containers use delegation below)
  document.getElementById('student-select').addEventListener('change', saveDraft);
  document.querySelectorAll('input[name=round]').forEach(r => r.addEventListener('change', saveDraft));
  document.getElementById('meta-skills-ratings').addEventListener('change', saveDraft);
  document.getElementById('skills-ratings').addEventListener('change', saveDraft);

  const reflContainer = document.getElementById('reflection-questions');
  REFLECTION_QUESTIONS.forEach(({ q, required, oneLine }, i) => {
    const div = document.createElement('div');
    div.className = 'form-group';
    const label = document.createElement('label');
    label.textContent = q;
    if (required) {
      const req = document.createElement('span');
      req.textContent = ' *';
      req.className = 'required-mark';
      label.appendChild(req);
    } else {
      const opt = document.createElement('span');
      opt.textContent = ' (optional)';
      opt.className = 'optional-mark';
      label.appendChild(opt);
    }
    const textarea = document.createElement('textarea');
    textarea.dataset.question = q;
    textarea.className = 'reflection-textarea';
    if (required) textarea.required = true;
    const baseHeight = 90;
    const height = oneLine ? 42 : i < 2 ? baseHeight * 1.5 : i >= 3 ? baseHeight * 0.5 : baseHeight;
    textarea.style.minHeight = `${height}px`;
    div.appendChild(label);
    div.appendChild(textarea);
    textarea.addEventListener('input', saveDraft);
    reflContainer.appendChild(div);
  });

  restoreDraft();
}

let duplicateExists = false;
async function checkDuplicate() {
  const studentId = document.getElementById('student-select').value;
  const round = document.querySelector('input[name=round]:checked')?.value;
  if (!studentId || !round) return;
  try {
    const { exists } = await apiFetch(`/api/assessments/check-duplicate?student_id=${studentId}&round=${round}`);
    duplicateExists = exists;
    document.getElementById('duplicate-warning').style.display = exists ? 'block' : 'none';
    if (!exists) document.getElementById('duplicate-confirm').checked = false;
  } catch {}
}

document.getElementById('student-select').addEventListener('change', checkDuplicate);
document.querySelectorAll('input[name=round]').forEach(r => r.addEventListener('change', checkDuplicate));

document.getElementById('video-file').addEventListener('change', e => {
  const file = e.target.files[0];
  if (file) {
    const mb = (file.size / 1024 / 1024).toFixed(1);
    document.getElementById('file-size').textContent = `File size: ${mb} MB`;
  }
});

document.getElementById('submit-btn').addEventListener('click', async () => {
  const bannerArea = document.getElementById('submit-error-area');
  const studentId = document.getElementById('student-select').value;
  const round = document.querySelector('input[name=round]:checked')?.value;
  const videoFile = document.getElementById('video-file').files[0];

  if (!studentId) return showBanner(bannerArea, 'Please select your name.');
  if (!round) return showBanner(bannerArea, 'Please select a round.');
  if (!videoFile) return showBanner(bannerArea, 'Please upload a recording.');

  if (duplicateExists && !document.getElementById('duplicate-confirm').checked) {
    return showBanner(bannerArea, 'Please confirm you want to replace your previous submission.');
  }

  const ratings = {};
  for (const sel of document.querySelectorAll('.competency-select')) {
    if (!sel.value) return showBanner(bannerArea, `Please rate: ${sel.dataset.competency}`);
    ratings[sel.dataset.competency] = sel.value;
  }

  const reflections = {};
  for (const ta of document.querySelectorAll('.reflection-textarea')) {
    if (ta.required && !ta.value.trim()) return showBanner(bannerArea, `Please answer: ${ta.dataset.question}`);
    reflections[ta.dataset.question] = ta.value.trim();
  }

  const formData = new FormData();
  formData.append('student_id', studentId);
  formData.append('round', round);
  formData.append('competency_ratings', JSON.stringify(ratings));
  formData.append('reflections', JSON.stringify(reflections));
  formData.append('video', videoFile);

  document.getElementById('submit-btn').disabled = true;
  document.getElementById('progress-area').style.display = 'block';
  const progressMsg = document.getElementById('progress-msg');
  progressMsg.textContent = 'Uploading… 0%';
  document.getElementById('progress-bar-fill').style.width = '0%';
  document.getElementById('progress-area').scrollIntoView({ behavior: 'smooth', block: 'center' });

  try {
    await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/assessments/submit');
      const fill = document.getElementById('progress-bar-fill');
      xhr.upload.addEventListener('progress', e => {
        if (e.lengthComputable) {
          const pct = Math.round((e.loaded / e.total) * 100);
          const mb = n => Math.round(n / 1024 / 1024);
          fill.style.width = `${pct}%`;
          progressMsg.textContent = pct < 100
            ? `Uploading… ${pct}% (${mb(e.loaded)} of ${mb(e.total)} MB)`
            : 'Upload complete. Finishing up…';
        }
      });
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve();
        } else {
          let message = 'Submission failed';
          try { message = JSON.parse(xhr.responseText).error || message; } catch {}
          reject(new Error(message));
        }
      };
      xhr.onerror = () => reject(new Error('The upload was interrupted before it finished. Please check your internet connection and try again.'));
      xhr.send(formData);
    });
    localStorage.removeItem(DRAFT_KEY);
    document.getElementById('progress-area').style.display = 'none';
    const successArea = document.getElementById('success-area');
    successArea.style.display = 'block';
    successArea.textContent = 'Your recording has successfully uploaded. Your mentor will be notified shortly.';
  } catch (err) {
    document.getElementById('submit-btn').disabled = false;
    document.getElementById('progress-area').style.display = 'none';
    showBanner(bannerArea, `${err.message} Your answers are saved on this page, so you can try again.`, 'error', { persistent: true });
  }
});

init();
