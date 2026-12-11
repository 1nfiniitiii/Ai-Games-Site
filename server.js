import 'dotenv/config';
import fs from 'fs/promises';
import Busboy from 'busboy';
import AdmZip from 'adm-zip';
import http from 'http';
import path from 'path';
import { createClient } from '@supabase/supabase-js';

const port = process.env.PORT || 3000;
const publicDir = path.join(import.meta.dirname, 'public');
const types = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.wav': 'audio/wav'
};

const DAY_MS = 24 * 60 * 60 * 1000;

async function cleanupExpiredPopularity() {
    const cutoff = new Date(Date.now() - DAY_MS).toISOString();
    await supabase
        .from('popularity_events')
        .delete()
        .lt('created_at', cutoff);
}

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);

function getJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {

    const pathname = decodeURIComponent(req.url.split('?')[0]);

    // ---------- Games list ----------
    if (pathname === "/api/games") {
        try {
            // 1. Delete any popularity points older than 24 hours
            await cleanupExpiredPopularity();

            // 2. Fetch approved games and active popularity events in parallel
            const [gamesRes, eventsRes] = await Promise.all([
                supabase
                    .from('games')
                    .select('name, folder, thumbnail')
                    .eq('approved', true),
                supabase
                    .from('popularity_events')
                    .select('game_folder, points')
            ]);

            if (gamesRes.error) throw gamesRes.error;
            if (eventsRes.error) throw eventsRes.error;

            // 3. Sum active points (last 24h) per game folder
            const totals = {};
            for (const row of eventsRes.data || []) {
                totals[row.game_folder] = (totals[row.game_folder] || 0) + row.points;
            }

            // 4. Attach popularity and sort highest first
            const games = gamesRes.data
                .map(g => ({
                    Name: g.name,
                    Folder: g.folder,
                    Thumbnail: g.thumbnail,
                    Popularity: totals[g.folder] || 0
                }))
                .sort((a, b) => b.Popularity - a.Popularity);

            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(games));
            return;
        } catch (err) {
            console.error(err);
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Could not load games" }));
            return;
        }
    }

    // ---------- Record popularity points ----------
    if (pathname === "/api/popularity" && req.method === "POST") {
        try {
            const { game, popularityCount } = await getJsonBody(req);
            const count = Math.floor(Number(popularityCount));

            if (!game || !Number.isFinite(count) || count <= 0) {
                res.writeHead(400, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ error: "Invalid game or popularityCount" }));
            }

            // Verify game exists
            const { data: rows, error: fetchError } = await supabase
                .from('games')
                .select('folder')
                .eq('folder', game)
                .limit(1);

            if (fetchError) throw fetchError;
            if (!rows?.length) {
                res.writeHead(404, { "Content-Type": "application/json" });
                return res.end(JSON.stringify({ error: "Game not found" }));
            }

            // Insert new popularity event stamped with now()
            const { error: insertError } = await supabase
                .from('popularity_events')
                .insert([{ game_folder: rows[0].folder, points: count }]);

            if (insertError) throw insertError;

            // Clean up any expired events while we're here
            await cleanupExpiredPopularity();

            res.writeHead(200, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ success: true }));
        } catch (err) {
            console.error(err);
            res.writeHead(500, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ error: "Could not update popularity" }));
        }
    }

  
    // ---------- Upload ----------
    if (pathname === "/api/upload" && req.method === "POST") {
        const fields = {};
        const files = {};
        let tooBig = false;

        const bb = Busboy({ headers: req.headers, limits: { fileSize: 25 * 1024 * 1024, files: 2 } });

        bb.on('field', (name, value) => { fields[name] = value; });

        bb.on('file', (name, stream) => {
            const chunks = [];
            stream.on('data', c => chunks.push(c));
            stream.on('limit', () => { tooBig = true; });
            stream.on('end', () => { files[name] = Buffer.concat(chunks); });
        });

        bb.on('close', async () => {
            try {
                if (fields.password !== process.env.UPLOAD_PASSWORD) {
                    res.writeHead(401, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "Wrong password" }));
                }
                if (tooBig || !files.zip || !files.thumbnail || !fields.name || !fields.update_password) {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "Missing field or file, or a file is over 25 MB" }));
                }

                // "Space Dodge!" -> "space-dodge"
                const folder = fields.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
                if (!folder) {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "Bad name" }));
                }

                const { data: existing } = await supabase.from('games').select('id').eq('folder', folder);
                if (existing.length) {
                    res.writeHead(409, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "A game with that name already exists" }));
                }

                // Unzip, strip wrapping folder, and check for index.html
                const zipEntries = new AdmZip(files.zip).getEntries().filter(e => !e.isDirectory);
                const firstParts = zipEntries.map(e => e.entryName.split('/')[0]);
                const hasRootDir = zipEntries.every(e => e.entryName.includes('/')) && new Set(firstParts).size === 1;

                const cleanFiles = [];
                for (const entry of zipEntries) {
                    let name = entry.entryName;
                    if (hasRootDir) name = name.slice(name.indexOf('/') + 1);
                    if (!name || name.includes('..') || name.startsWith('/') || name.startsWith('__MACOSX')) continue;
                    cleanFiles.push({ name, entry });
                }

                const hasIndexHtml = cleanFiles.some(f => f.name.toLowerCase() === 'index.html');
                if (!hasIndexHtml) {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "ZIP must contain an index.html file" }));
                }

                // Upload every validated file to the bucket
                for (const { name, entry } of cleanFiles) {
                    const { error } = await supabase.storage.from('games').upload(
                        `${folder}/${name}`, entry.getData(),
                        { contentType: types[path.extname(name).toLowerCase()] || 'application/octet-stream' }
                    );
                    if (error) throw error;
                }

                // Thumbnail
                const { error: thumbError } = await supabase.storage.from('games').upload(
                    `${folder}/thumbnail.png`, files.thumbnail, { contentType: 'image/png', upsert: true }
                );
                if (thumbError) throw thumbError;

                // Add the row, hidden until approved, storing update_password in password
                const { error: dbError } = await supabase
                    .from('games')
                    .insert([{
                        name: fields.name,
                        folder,
                        thumbnail: 'thumbnail.png',
                        approved: false,
                        password: fields.update_password
                    }]);
                if (dbError) throw dbError;

                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ message: "Game uploaded successfully" }));
            } catch (err) {
                console.error(err);
                res.writeHead(500, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Could not upload game" }));
            }
        });

        req.pipe(bb);
        return;
    }

    // ---------- Update existing game ----------
    if (pathname === "/api/update" && req.method === "POST") {
        const fields = {};
        const files = {};
        let tooBig = false;

        const bb = Busboy({ headers: req.headers, limits: { fileSize: 25 * 1024 * 1024, files: 1 } });

        bb.on('field', (name, value) => { fields[name] = value; });

        bb.on('file', (name, stream) => {
            const chunks = [];
            stream.on('data', c => chunks.push(c));
            stream.on('limit', () => { tooBig = true; });
            stream.on('end', () => { files[name] = Buffer.concat(chunks); });
        });

        bb.on('close', async () => {
            try {
                if (tooBig || !files.zip || !fields.game || !fields.password) {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "Missing game, password, or zip file, or file is over 25 MB" }));
                }

                // Look up the game in Supabase by folder or name
                const { data: rows, error: lookupError } = await supabase
                    .from('games')
                    .select('id, folder, name, password')
                    .or(`folder.eq.${fields.game},name.eq.${fields.game}`);

                if (lookupError) throw lookupError;

                const game = rows?.[0];
                if (!game) {
                    res.writeHead(404, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "Game not found" }));
                }

                // Check password against the password column
                if (!game.password || fields.password !== game.password) {
                    res.writeHead(401, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "Wrong password" }));
                }

                // Unzip, strip wrapping folder, and check for index.html
                const zipEntries = new AdmZip(files.zip).getEntries().filter(e => !e.isDirectory);
                const firstParts = zipEntries.map(e => e.entryName.split('/')[0]);
                const hasRootDir = zipEntries.every(e => e.entryName.includes('/')) && new Set(firstParts).size === 1;

                const cleanFiles = [];
                for (const entry of zipEntries) {
                    let name = entry.entryName;
                    if (hasRootDir) name = name.slice(name.indexOf('/') + 1);
                    if (!name || name.includes('..') || name.startsWith('/') || name.startsWith('__MACOSX')) continue;
                    cleanFiles.push({ name, entry });
                }

                const hasIndexHtml = cleanFiles.some(f => f.name.toLowerCase() === 'index.html');
                if (!hasIndexHtml) {
                    res.writeHead(400, { "Content-Type": "application/json" });
                    return res.end(JSON.stringify({ error: "ZIP must contain an index.html file" }));
                }

                const targetFolder = game.folder || fields.game;

                // Remove old files in the folder (keeping thumbnail.png) before uploading new ones
                const { data: existingFiles } = await supabase.storage.from('games').list(targetFolder);
                if (existingFiles?.length) {
                    const toDelete = existingFiles
                        .filter(f => f.name !== 'thumbnail.png')
                        .map(f => `${targetFolder}/${f.name}`);
                    if (toDelete.length) {
                        await supabase.storage.from('games').remove(toDelete);
                    }
                }

                // Upload the new files (including index.html) inside <targetFolder>/
                for (const { name, entry } of cleanFiles) {
                    const { error } = await supabase.storage.from('games').upload(
                        `${targetFolder}/${name}`,
                        entry.getData(),
                        {
                            contentType: types[path.extname(name).toLowerCase()] || 'application/octet-stream',
                            upsert: true
                        }
                    );
                    if (error) throw error;
                }

                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ message: "Game updated successfully!" }));
            } catch (err) {
                console.error(err);
                res.writeHead(500, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Could not update game" }));
            }
        });

        req.pipe(bb);
        return;
    }

    // ---------- Game files from the bucket ----------
    if (pathname.startsWith('/games/')) {
        const bucketPath = pathname.slice('/games/'.length);
        const folder = bucketPath.split('/')[0];

        const { data: game, error: gameErr } = await supabase
            .from('games').select('id').eq('folder', folder).eq('approved', true);
        console.log('folder:', folder, 'table rows:', game, 'error:', gameErr);

        if (!game?.length) {
            res.writeHead(404, { "Content-Type": "text/plain" });
            return res.end('Not found');
        }

        const { data, error } = await supabase.storage.from('games').download(bucketPath);
        console.log('bucketPath:', bucketPath, 'download error:', error);

        if (error) {
            res.writeHead(404, { "Content-Type": "text/plain" });
            return res.end('Not found');
        }

        res.writeHead(200, { 'Content-Type': types[path.extname(bucketPath)] || 'application/octet-stream' });
        return res.end(Buffer.from(await data.arrayBuffer()));
    }

    // ---------- Admin: list unapproved games ----------
    if (pathname === "/api/adminGames") {
        const sentPass = String(req.headers["x-admin-password"]);
        const thisPass = String(process.env.ADMIN_PASSWORD);
        if (sentPass !== thisPass) {
            res.writeHead(401, { "Content-Type": "text/plain" });
            res.end("Invalid Password");
            return;
        }
        try {
            const { data, error } = await supabase
                .from('games')
                .select('name, folder, thumbnail')
                .eq('approved', false);

            if (error) throw error;

            const games = data.map(g => ({ Name: g.name, Folder: g.folder, Thumbnail: g.thumbnail }));

            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify(games));
            return;
        } catch (err) {
            console.error(err);
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Could not load games" }));
            return;
        }
    }

    // ---------- Admin: approve a game ----------
    if (pathname === "/api/aprove" && req.method === "POST") {
        if (String(req.headers['x-admin-password']) !== String(process.env.ADMIN_PASSWORD)) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: 'Unauthorized' }));
        }

        try {
            const { folder } = await getJsonBody(req);

            if (!folder) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: 'Missing folder' }));
            }

            const { data, error } = await supabase
                .from('games')
                .update({ approved: true })
                .eq('folder', folder)
                .eq('approved', false)
                .select();

            if (error) {
                console.error(error);
                res.writeHead(500, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: error.message }));
            }

            if (!data || data.length === 0) {
                res.writeHead(404, { 'Content-Type': 'application/json' });
                return res.end(JSON.stringify({ error: 'Game not found or already approved' }));
            }

            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ success: true }));

        } catch (err) {
            console.error(err);
            res.writeHead(400, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: 'Invalid JSON body' }));
        }
    }

    // ---------- Pages and static files ----------
    const pages = {
        '/': '/index.html',
        '/upload': '/upload.html',
        '/admin': '/admin.html'
    };

    let target = pages[pathname] || pathname;

    // Every /embed/<game> address shows the same play page
    if (pathname.startsWith('/embed/')) {
        target = '/embed.html';
    }

    // Every /update.html or /update.html/<game> address shows update.html
    if (pathname.startsWith('/update.html')) {
        target = '/update.html';
    }

    const realfilepath = path.join(publicDir, target);

    if (!realfilepath.startsWith(publicDir)) {
        res.writeHead(403, { "Content-Type": "text/plain" });
        res.end("Access denied");
        return;
    }

    try {
        const data = await fs.readFile(realfilepath);
        res.writeHead(200, { "Content-Type": types[path.extname(realfilepath)] || "text/plain" });
        res.end(data);
    } catch (err) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("File not found");
    }
});

server.listen(port, () => {
    console.log(`Server running on port ${port}`);
});
