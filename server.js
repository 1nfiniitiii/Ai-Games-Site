import { errorMonitor } from 'events';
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

const server = http.createServer(async (req, res)=>{
    
    const pathname = decodeURIComponent(req.url.split('?')[0]);
    
    if(pathname === "/api/games"){
        try{
            console.log("Getting request")
            const gamesPath = path.join(import.meta.dirname, "games.json");
            var games = await fs.readFile(gamesPath);
            res.writeHead(200, {"Content-Type" : "application/json"});
            res.end(games);
            return
        }
        catch (err) {
            console.error(err);
            res.writeHead(500, {"Content-Type" : "application/json"});
            res.end(JSON.stringify({ error: "Could not load games" }));
            return;
        }
    };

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
