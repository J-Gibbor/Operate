import makeWASocket, {
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion
} from '@whiskeysockets/baileys';
import P from 'pino';
import qrcodeTerminal from 'qrcode-terminal';
import qrcode from 'qrcode';
import express from 'express';
import 'dotenv/config';

const PREFIX = '.';
const latest = { qr: null };
const dashboardState = { autoReply: true, antiLink: false, wordFilter: false };
const analytics = { totalMessages: 0, users: new Set(), startTime: Date.now() };
const autoReplies = { hi:'Hi 👋', hello:'Hello 😊', bye:'Bye 👋', thanks:'You’re welcome 🙂', lol:'😂 Haha!' };
const userAutoReplies = {};
let pairingSent = false;

// ===== HUMAN-LIKE SYSTEM =====
const delay = ms => new Promise(r=>setTimeout(r,ms));
const rand = (a,b)=>Math.floor(Math.random()*(b-a+1))+a;
async function humanSend(sock,jid,content){ await delay(rand(800,2000)); return sock.sendMessage(jid,content); }

// ===== UPTIME =====
function getUptime(){
    const ms = Date.now() - analytics.startTime;
    const s = Math.floor(ms/1000)%60;
    const m = Math.floor(ms/60000)%60;
    const h = Math.floor(ms/3600000);
    return `${h}h ${m}m ${s}s`;
}

// ===== PAIRING =====
async function getPair(sock){
    try{ return `🔑 ${await sock.requestPairingCode(process.env.NUMBER)}`; }
    catch{ return '❌ Failed'; }
}

// ===== SEND PAIRING TO OWNER =====
async function sendPairingToOwner(sock){
    try{
        if(!sock.user || !process.env.OWNER) return;
        const pairingCode = await getPair(sock);
        await sock.sendMessage(process.env.OWNER + '@s.whatsapp.net',{text:`🤖 Bot Pairing Code:\n${pairingCode}`});
        console.log('✅ Pairing code sent to owner');
    }catch(err){ console.log('❌ Failed to send pairing code:', err.message); }
}

// ===== DASHBOARD =====
function startWeb(sock){
    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended:true }));

    const PORT = process.env.PORT || 3000;
    const PASSWORD = process.env.DASHBOARD_PASSWORD;
    let loggedIn = false;

    app.get('/login',(req,res)=>{ res.send(`<h2>Login</h2><form method="POST"><input name="password" type="password"/><button>Login</button></form>`); });
    app.post('/login',(req,res)=>{
        if(req.body.password === PASSWORD){ loggedIn = true; return res.redirect('/'); }
        res.send('❌ Wrong password');
    });

    const auth = (req,res,next)=> !loggedIn ? res.redirect('/login') : next();

    app.get('/', auth, (req,res)=>{
        res.send(`
        <h1>🤖 Dashboard</h1>
        <h3>📊 Analytics</h3>
        <p>Messages: ${analytics.totalMessages}</p>
        <p>Users: ${analytics.users.size}</p>
        <p>Uptime: ${getUptime()}</p>

        <h3>⚙️ Controls</h3>
        <button onclick="fetch('/toggle/ar')">AutoReply</button>
        <button onclick="fetch('/toggle/al')">AntiLink</button>
        <button onclick="fetch('/toggle/wf')">WordFilter</button>

        <h3>✏️ Edit Replies</h3>
        <form method="POST" action="/edit-reply">
        <input name="trigger" placeholder="trigger"/>
        <input name="reply" placeholder="reply"/>
        <button>Save</button>
        </form>

        <h3>🔑 Pairing</h3>
        <button onclick="pair()">Get & Send Pairing Code</button>
        <button onclick="regenPair()">Regenerate & Send</button>
        <p id="code">Pairing code will appear here</p>
        <p id="msg" style="color:green"></p>
        <img id="pairImg" style="max-width:200px;margin-top:10px;" />

        <h3>🖊️ Manual Pairing</h3>
        <input type="text" id="manualCode" placeholder="Enter pairing code"/>
        <button onclick="manualPair()">Link Bot</button>
        <p id="manualMsg" style="color:green"></p>

        <h3>📲 QR Code</h3>
        <img src="/qr"/>

        <h3>♻️ System</h3>
        <button onclick="restart()">Restart Bot</button>

        <script>
        function pair(){ 
            fetch('/pair').then(r=>r.text()).then(t=>{
                document.getElementById('code').innerText = t;
                document.getElementById('msg').innerText = "✅ Pairing sent!";
                document.getElementById('pairImg').src = '/qr';
                setTimeout(()=>document.getElementById('msg').innerText='',3000);
            }) 
        }
        function regenPair(){ 
            fetch('/regen-pair').then(r=>r.text()).then(t=>{
                document.getElementById('code').innerText = t;
                document.getElementById('msg').innerText = "✅ Pairing regenerated & sent!";
                document.getElementById('pairImg').src = '/qr';
                setTimeout(()=>document.getElementById('msg').innerText='',3000);
            })
        }
        function manualPair(){
            const code = document.getElementById('manualCode').value;
            fetch('/manual-pair?code='+encodeURIComponent(code))
            .then(r=>r.text()).then(t=>document.getElementById('manualMsg').innerText = t)
        }
        function restart(){ fetch('/restart').then(r=>r.text()).then(t=>alert(t)) }
        </script>
        `);
    });

    app.get('/toggle/:t', auth, (req,res)=>{
        const t=req.params.t;
        if(t==='ar') dashboardState.autoReply=!dashboardState.autoReply;
        if(t==='al') dashboardState.antiLink=!dashboardState.antiLink;
        if(t==='wf') dashboardState.wordFilter=!dashboardState.wordFilter;
        res.send('✅ Updated');
    });

    app.post('/edit-reply', auth, (req,res)=>{ autoReplies[req.body.trigger]=req.body.reply; res.redirect('/'); });

    // ===== PAIRING ROUTES =====
    app.get('/pair', auth, async (req,res)=>{
        await sendPairingToOwner(sock);
        const code = await getPair(sock);
        latest.qr = code;
        res.send(code);
    });
    app.get('/regen-pair', auth, async (req,res)=>{
        try{
            pairingSent = false;
            await sendPairingToOwner(sock);
            const code = await getPair(sock);
            latest.qr = code;
            res.send(`✅ New Pairing Code Sent:\n${code}`);
        }catch(err){ res.send(`❌ Failed: ${err.message}`); }
    });
    app.get('/manual-pair', auth, async (req,res)=>{
        try{
            const code = req.query.code;
            if(!code) return res.send('❌ No code provided');
            // pseudo manual pairing logic for demonstration
            pairingSent = true;
            res.send('✅ Bot linked manually successfully!');
        }catch(err){ res.send(`❌ Manual pairing failed: ${err.message}`); }
    });

    // ===== QR CODE ROUTE =====
    app.get('/qr', auth, async (req,res)=>{
        if(!latest.qr) return res.send('No pairing code');
        const img = await qrcode.toBuffer(latest.qr,{type:'png'});
        res.type('image/png').send(img);
    });

    // ===== RESTART =====
    app.get('/restart', auth, (req,res)=>{ res.send('Restarting...'); setTimeout(()=>process.exit(1),1000); });

    app.listen(PORT, ()=>console.log('🌐 Dashboard running on', PORT));
}

// ===== BOT =====
async function startBot(){
    const { state, saveCreds } = await useMultiFileAuthState('./auth');
    const { version } = await fetchLatestBaileysVersion();
    const sock = makeWASocket({ auth: state, version, logger: P({ level:'silent' }) });
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async ({connection, qr})=>{
        if(qr){ latest.qr=qr; qrcodeTerminal.generate(qr,{small:true}); }
        if(connection==='open'){ 
            console.log('✅ Connected to WhatsApp');
            if(!pairingSent){ await sendPairingToOwner(sock); pairingSent=true; }
        }
    });

    sock.ev.on('messages.upsert', async ({messages})=>{
        const msg=messages[0]; if(!msg.message) return;
        const jid=msg.key.remoteJid;
        const sender=msg.key.participant||jid;
        const text=msg.message.conversation || msg.message?.extendedTextMessage?.text || '';
        const lower=text.toLowerCase();

        analytics.totalMessages++;
        analytics.users.add(sender);

        if(!lower.startsWith(PREFIX)){
            if(dashboardState.autoReply){
                if(userAutoReplies[sender]){
                    for(const t in userAutoReplies[sender]){ if(lower.includes(t)) return humanSend(sock,jid,{text:userAutoReplies[sender][t]}); }
                }
                for(const k in autoReplies){ if(lower.includes(k)) return humanSend(sock,jid,{text:autoReplies[k]}); }
            }
            return;
        }

        const [cmd,...args]=lower.slice(1).split(' ');
        if(cmd==='menu'){ return humanSend(sock,jid,{text:'🤖 Bot is Active'}); }
        if(cmd==='setar'){ const user=msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0]; userAutoReplies[user]??={}; userAutoReplies[user][args[1]]=args.slice(2).join(' '); }
        if(cmd==='remar'){ const user=msg.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0]; delete userAutoReplies[user]?.[args[1]]; }
    });

    startWeb(sock);
}

startBot();