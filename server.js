require('dotenv').config();
const path = require('path');
const express = require('express');
const { loadDatabase } = require('./src/driveService');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/chart.js', express.static(
    path.join(__dirname, 'node_modules', 'chart.js', 'dist', 'chart.umd.js')
));

const KNOWN_TYPES = new Set([
    'cigarette', 'joint', 'thc_joint', 'cbd_joint', 'weed_joint', 'polen_joint',
]);

app.get('/api/dashboard', async (req, res) => {
    try {
        // Always re-fetch from Drive; the cache is only a fallback when Drive is unreachable.
        const result = await loadDatabase({ force: true });
        const db = result.data || {};
        const entries = (db.entries || [])
            .map(e => ({
                id: e.id,
                type: KNOWN_TYPES.has(e.type) ? e.type : 'other',
                createdAt: e.createdAt,
            }))
            .filter(e => e.createdAt && !Number.isNaN(Date.parse(e.createdAt)))
            .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

        res.json({
            exportedAt: db.exportedAt || null,
            entryCount: entries.length,
            fetchedAt: new Date(result.fetchedAt).toISOString(),
            fileModifiedTime: result.fileMeta?.modifiedTime || null,
            stale: result.stale || false,
            entries,
        });
    } catch (err) {
        console.error('Dashboard error:', err.message);
        res.status(502).json({ error: `Could not load data from Google Drive: ${err.message}` });
    }
});

app.listen(PORT, () => {
    console.log(`Quit-smoking dashboard running at http://localhost:${PORT}`);
});
