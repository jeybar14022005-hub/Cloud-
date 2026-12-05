const app = require('./src/app');

// Render requires reading process.env.PORT (Render uses port 10000 by default)
const PORT = process.env.PORT || 3000;

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server started and listening on 0.0.0.0:${PORT}`);
});
