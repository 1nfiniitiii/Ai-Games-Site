import { errorMonitor } from 'events';
import fs from 'fs/promises';
import http from 'http';
import path from 'path';
const port = process.env.port || 3000;

const server = http.createServer(async (req, res)=>{
    const filepath = path.join(import.meta.dirname, "public/", "index.html");
    const gamesPath = path.join(import.meta.dirname, "games.json");
    var homePage = await fs.readFile(filepath);
    var games = await fs.readFile(gamesPath);
    if(req.url === "/api/games"){
        try{
            res.writeHead(200, {"Content-Type" : "application/json"});
            console.log("Done")
            console.log(games);
            res.end(games);
            return
        }
        catch{
            res.writeHead(404, {"Content-Type" : "application/json"});
            res.end(err);
            return;
        };
    };
    res.writeHead(200, {"Content-Type": "text/html"});
    res.end(homePage);
    console.log(homePage)
    console.log("on homepage")
    return;
});

server.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
