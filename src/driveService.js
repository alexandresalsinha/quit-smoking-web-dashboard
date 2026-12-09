const { google } = require('googleapis');

const FOLDER_ID = process.env.DRIVE_FOLDER_ID;
const FILE_NAME = process.env.DRIVE_FILE_NAME || 'smoke-log-backup.json';
const CACHE_TTL_MS = (Number(process.env.CACHE_TTL_MINUTES) || 5) * 60 * 1000;

const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET
);
oauth2Client.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });

const drive = google.drive({ version: 'v3', auth: oauth2Client });

let cache = null; // { data, fileMeta, fetchedAt }

async function findFile() {
    const res = await drive.files.list({
        q: `name = '${FILE_NAME}' and '${FOLDER_ID}' in parents and trashed = false`,
        fields: 'files(id, name, size, modifiedTime)',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
    });
    const file = res.data.files[0];
    if (!file) {
        throw new Error(`File "${FILE_NAME}" not found in Drive folder ${FOLDER_ID}`);
    }
    return file;
}

async function downloadJson(fileId) {
    const res = await drive.files.get(
        { fileId, alt: 'media' },
        { responseType: 'text' }
    );
    return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
}

async function loadDatabase({ force = false } = {}) {
    const fresh = cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS;
    if (fresh && !force) return { ...cache, stale: false };

    try {
        const fileMeta = await findFile();
        const data = await downloadJson(fileMeta.id);
        cache = { data, fileMeta, fetchedAt: Date.now() };
        return { ...cache, stale: false };
    } catch (err) {
        if (cache) {
            // Drive unreachable — serve the last good copy and say so.
            return { ...cache, stale: true, error: err.message };
        }
        throw err;
    }
}

module.exports = { loadDatabase };
