import { errorMonitor } from 'events';
import 'dotenv/config';
import fs from 'fs/promises';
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
    if(pathname === "/api/admin"){
        
    }

    const target = pathname.startsWith("/embed/") ? 'embed.html' : pathname;
    var filepath = path.join(publicDir, target === '/' ? 'index.html' : target);

    if (!filepath.startsWith(publicDir)) {
        res.writeHead(403, {"Content-Type": "text/plain"});
        res.end("Access denied");
        return;
    }


    try {
        const data = await fs.readFile(filepath);
        res.writeHead(200, {"Content-Type": types[path.extname(filepath)] || "text/plain"});
        res.end(data);
    } catch (err) {
        res.writeHead(404, {"Content-Type": "text/plain"});
        res.end("File not found");
    }
});

server.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
