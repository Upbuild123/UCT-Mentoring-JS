require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');

fs.mkdirSync(path.join(__dirname, 'uploads'), { recursive: true });

const app = express();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api/students', require('./routes/students'));
app.use('/api/mentors', require('./routes/mentors'));
app.use('/api/assessments', require('./routes/assessments'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/icf', require('./routes/icf'));
app.use('/api/competency-review', require('./routes/competency-review'));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

app.use((err, req, res, next) => {
  console.error(err.stack);
  const status = err.status || err.statusCode || 500;
  const message = process.env.NODE_ENV === 'production' && status === 500
    ? 'Internal server error'
    : (err.message || 'Internal server error');
  res.status(status).json({ error: message });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
  const server = app.listen(PORT, () => console.log(`Listening on port ${PORT}`));
  // Allow long-running uploads of large video files on slow connections
  server.requestTimeout = 30 * 60 * 1000;
  server.headersTimeout = 30 * 60 * 1000;

  // Supabase's free tier pauses projects after 7 days without activity, so touch the
  // database twice a day to keep it awake between courses. It reads real rows: a count-only
  // request did not stop Supabase from flagging the project as inactive.
  const keepDatabaseAwake = async () => {
    const { data, error } = await require('./services/supabase')
      .from('assessments').select('id, status').order('id', { ascending: false }).limit(5);
    if (error) console.error('Database keep-alive failed:', error.message);
    else console.log(`Database keep-alive ok (${data.length} rows read)`);
  };
  keepDatabaseAwake();
  setInterval(keepDatabaseAwake, 12 * 60 * 60 * 1000);
}

module.exports = app;
