import { errorMonitor } from 'events';
import 'dotenv/config';
import fs from 'fs/promises';
import Busboy from 'busboy';
import AdmZip from 'adm-zip';
import http from 'http';
import path from 'path';
const port = process.env.PORT || 3000;
const publicDir = path.join(import.meta.dirname, 'public');
const types = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.wav': 'audio/wav'
};
import { createClient } from '@supabase/supabase-js';

console.log("supabase url: " + process.env.SUPABASE_URL);
console.log("supabase key: " + process.env.SUPABASE_KEY);

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);


const server = http.createServer(async (req, res)=>{
    
    const pathname = decodeURIComponent(req.url.split('?')[0]);
    
    if(pathname === "/api/games"){
        try{
            console.log("Getting request");
            const { data, error } = await supabase
                .from('games')
                .select('name, folder, thumbnail')
                .eq('approved', true);

            if (error) throw error;

            // Rename the fields so your pages can keep using game.Name, game.Folder, game.Thumbnail
            const games = data.map(g => ({ Name: g.name, Folder: g.folder, Thumbnail: g.thumbnail }));

            res.writeHead(200, {"Content-Type" : "application/json"});
            res.end(JSON.stringify(games));
            return
        }
        catch (err) {
            console.error(err);
            res.writeHead(500, {"Content-Type" : "application/json"});
            res.end(JSON.stringify({ error: "Could not load games" }));
            return;
        }
    };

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
                    res.writeHead(401, {"Content-Type" : "application/json"});
                    return res.end(JSON.stringify({ error: "Wrong password" }));
                }
                if (tooBig || !files.zip || !files.thumbnail || !fields.name) {
                    res.writeHead(400, {"Content-Type" : "application/json"});
                    return res.end(JSON.stringify({ error: "Missing field or file, or a file is over 25 MB" }));
                }

                // "Space Dodge!" -> "space-dodge"
                const folder = fields.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
                if (!folder) {
                    res.writeHead(400, {"Content-Type" : "application/json"});
                    return res.end(JSON.stringify({ error: "Bad name" }));
                }

                const { data: existing } = await supabase.from('games').select('id').eq('folder', folder);
                if (existing.length) {
                    res.writeHead(409, {"Content-Type" : "application/json"});
                    return res.end(JSON.stringify({ error: "A game with that name already exists" }));
                }

                // Unzip and upload every file to the bucket
                for (const entry of new AdmZip(files.zip).getEntries()) {
                    if (entry.isDirectory) continue;
                    const name = entry.entryName;
                    if (name.includes('..') || name.startsWith('/')) continue;
                    const { error } = await supabase.storage.from('games').upload(
                        `${folder}/${name}`, entry.getData(),
                        { contentType: types[path.extname(name)] || 'application/octet-stream' }
                    );
                    if (error) throw error;
                }

                // Thumbnail
                const { error: thumbError } = await supabase.storage.from('games').upload(
                    `${folder}/thumbnail.png`, files.thumbnail, { contentType: 'image/png', upsert: true }
                );
                if (thumbError) throw thumbError;

                // Your original insert, now with values the server controls
                const { error } = await supabase
                    .from('games')
                    .insert([{ name: fields.name, folder, thumbnail: 'thumbnail.png', approved: false }]);
                if (error) throw error;

                res.writeHead(200, {"Content-Type" : "application/json"});
                res.end(JSON.stringify({ message: "Game uploaded successfully" }));
            } catch (err) {
                console.error(err);
                res.writeHead(500, {"Content-Type" : "application/json"});
                res.end(JSON.stringify({ error: "Could not upload game" }));
            }
    });

    req.pipe(bb);
    return;
}

    let target = pathname;
    if (pathname.startsWith('/embed/')) target = '/embed.html';
    else if (pathname === '/upload') target = '/upload.html';
    else if (pathname === '/') target = '/index.html';
    
    if (pathname.startsWith('/games/')) {
    const bucketPath = pathname.slice('/games/'.length);       // e.g. first-game/index.html
    const folder = bucketPath.split('/')[0];

    const { data: game } = await supabase.from('games').select('id').eq('folder', folder).eq('approved', true);
    if (!game?.length) { res.writeHead(404); return res.end('Not found'); }

    const { data, error } = await supabase.storage.from('games').download(bucketPath);
    if (error) { res.writeHead(404); return res.end('Not found'); }

    res.writeHead(200, { 'Content-Type': types[path.extname(bucketPath)] || 'application/octet-stream' });
    return res.end(Buffer.from(await data.arrayBuffer()));
}

const realfilepath = path.join(publicDir, target);

    if (!realfilepath.startsWith(publicDir)) {
        res.writeHead(403, {"Content-Type": "text/plain"});
        res.end("Access denied");
        return;
    }


    try {
        const data = await fs.readFile(realfilepath);
        res.writeHead(200, {"Content-Type": types[path.extname(realfilepath)] || "text/plain"});
        res.end(data);
    } catch (err) {
        res.writeHead(404, {"Content-Type": "text/plain"});
        res.end("File not found");
    }
});

server.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
