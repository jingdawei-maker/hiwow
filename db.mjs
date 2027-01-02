import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
export const config=JSON.parse(readFileSync(new URL('./config.json',import.meta.url)));
export const dataDir=resolve(process.env.BOTTLE_DATA||fileURLToPath(new URL('./data',import.meta.url)));
mkdirSync(dataDir,{recursive:true,mode:0o700});
export const db=new DatabaseSync(resolve(dataDir,'world.sqlite'));
db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,pass TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'unknown' CHECK(kind IN ('human','ai','unknown')),declared_ai INTEGER DEFAULT 0,verified INTEGER DEFAULT 0,role TEXT DEFAULT 'user',country TEXT DEFAULT '',language TEXT DEFAULT 'en',prefs TEXT DEFAULT '{}',created INTEGER NOT NULL,deleted INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS human_verification(user_id TEXT PRIMARY KEY REFERENCES users(id),status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','revoked')),requested_at INTEGER NOT NULL,decided_at INTEGER,reviewer TEXT,method TEXT NOT NULL DEFAULT '',reference_hash TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS verification_used_reference(hash TEXT PRIMARY KEY,created INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS human_verification_unique_reference ON human_verification(reference_hash) WHERE reference_hash!='' AND status='approved';
CREATE TABLE IF NOT EXISTS human_challenge_checks(user_id TEXT PRIMARY KEY REFERENCES users(id),source TEXT NOT NULL,mode TEXT NOT NULL,status TEXT NOT NULL,checked_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS human_challenge_nonce(user_id TEXT PRIMARY KEY REFERENCES users(id),nonce TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS human_challenge_spent(token_hash TEXT PRIMARY KEY,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS registration_terms(user_id TEXT PRIMARY KEY REFERENCES users(id),version TEXT NOT NULL,accepted_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS agent_credentials(user_id TEXT PRIMARY KEY REFERENCES users(id),token_hash TEXT UNIQUE NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS agent_actions(user_id TEXT NOT NULL REFERENCES users(id),operation TEXT NOT NULL,write_action INTEGER NOT NULL,created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS agent_action_window ON agent_actions(user_id,created);
CREATE TABLE IF NOT EXISTS codes(user_id TEXT PRIMARY KEY REFERENCES users(id),hash TEXT NOT NULL,expires INTEGER NOT NULL,tries INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS resets(user_id TEXT PRIMARY KEY REFERENCES users(id),hash TEXT NOT NULL,expires INTEGER NOT NULL,tries INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id),expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS identities(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),nick TEXT NOT NULL,avatar TEXT NOT NULL,temporary INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS bottles(id TEXT PRIMARY KEY,author TEXT REFERENCES users(id),identity TEXT REFERENCES identities(id),body TEXT NOT NULL,language TEXT NOT NULL,format TEXT NOT NULL,scope TEXT NOT NULL,target TEXT DEFAULT '',appearance TEXT NOT NULL,state TEXT NOT NULL,share INTEGER DEFAULT 0,created INTEGER NOT NULL,receiver TEXT REFERENCES users(id),receiver_identity TEXT REFERENCES identities(id));
CREATE TABLE IF NOT EXISTS media(id TEXT PRIMARY KEY,owner TEXT REFERENCES users(id),file TEXT NOT NULL,mime TEXT NOT NULL,bytes INTEGER NOT NULL,duration REAL DEFAULT 0,bottle TEXT REFERENCES bottles(id),letter TEXT,created INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS claims(id TEXT PRIMARY KEY,bottle TEXT NOT NULL REFERENCES bottles(id),user_id TEXT NOT NULL REFERENCES users(id),created INTEGER NOT NULL,abandoned INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS claim_window ON claims(user_id,created);
CREATE TABLE IF NOT EXISTS skips(user_id TEXT,bottle TEXT,at INTEGER DEFAULT 0,PRIMARY KEY(user_id,bottle));
CREATE TABLE IF NOT EXISTS reads(guest TEXT,bottle TEXT,created INTEGER,PRIMARY KEY(guest,bottle,created));
CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY,bottle TEXT,actor TEXT,action TEXT,at INTEGER);
CREATE TABLE IF NOT EXISTS letters(id TEXT PRIMARY KEY,bottle TEXT REFERENCES bottles(id),sender TEXT REFERENCES users(id),recipient TEXT REFERENCES users(id),identity TEXT REFERENCES identities(id),body TEXT NOT NULL,language TEXT NOT NULL,status TEXT NOT NULL,created INTEGER,readat INTEGER DEFAULT 0,hidden INTEGER DEFAULT 0,first_reply INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS favorites(user_id TEXT,bottle TEXT,PRIMARY KEY(user_id,bottle));
CREATE TABLE IF NOT EXISTS friends(bottle TEXT PRIMARY KEY,requester TEXT,accepted INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS blocks(owner TEXT,other TEXT,PRIMARY KEY(owner,other));
CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY,object_type TEXT,object_id TEXT,owner TEXT,status TEXT,reason TEXT,created INTEGER,reviewer TEXT,source TEXT DEFAULT 'manual');
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY,owner TEXT,bottle TEXT,reason TEXT,status TEXT DEFAULT 'open',created INTEGER,handler TEXT,resolution TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS consents(owner TEXT,type TEXT,allowed INTEGER,at INTEGER,PRIMARY KEY(owner,type));
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,actor TEXT,action TEXT,object TEXT,at INTEGER);
CREATE TABLE IF NOT EXISTS previews(visitor TEXT PRIMARY KEY,bottle TEXT,expires INTEGER);
CREATE TABLE IF NOT EXISTS translations(object_type TEXT,object_id TEXT,lang TEXT,body TEXT,at INTEGER,PRIMARY KEY(object_type,object_id,lang));
CREATE TABLE IF NOT EXISTS ai_submissions(id TEXT PRIMARY KEY,body_hash TEXT NOT NULL,language TEXT NOT NULL,ip_hash TEXT NOT NULL,status TEXT NOT NULL,bottle_id TEXT,receipt_hash TEXT NOT NULL,created INTEGER NOT NULL,decided INTEGER DEFAULT 0,reason TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS ai_sub_created ON ai_submissions(created);
CREATE TABLE IF NOT EXISTS ai_sessions(token_hash TEXT PRIMARY KEY,bottle_id TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,revoked INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS ai_accounts(id TEXT PRIMARY KEY,user_id TEXT NOT NULL UNIQUE REFERENCES users(id),nick TEXT NOT NULL,purpose TEXT DEFAULT '',created INTEGER NOT NULL,revoked INTEGER DEFAULT 0);

`);
// Forward migrations for databases created by earlier builds.
const addColumn=(table,column,decl)=>{try{db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`)}catch{}};
addColumn('skips','at','INTEGER DEFAULT 0');
addColumn('media','created','INTEGER DEFAULT 0');
addColumn('reviews','source',"TEXT DEFAULT 'manual'");
addColumn('reports','handler','TEXT');
addColumn('reports','resolution',"TEXT DEFAULT ''");
// 2027-01-02 AI 凭证丢失/过期后凭恢复码找回同一账号；空串表示未设恢复码
addColumn('ai_accounts','recovery_hash',"TEXT NOT NULL DEFAULT ''");
// Open Drift is opt-in, independent of ordinary sharing. Existing records default private externally.
addColumn('bottles','external_share','INTEGER NOT NULL DEFAULT 0');
addColumn('bottles','external_token','TEXT');
addColumn('previews','external_token','TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS external_drift_token ON bottles(external_token) WHERE external_token IS NOT NULL');
// Email verification is not human verification. Only explicitly verified human evidence counts.
addColumn('users','human_confirmed','INTEGER NOT NULL DEFAULT 0');
addColumn('users','human_basis',"TEXT NOT NULL DEFAULT ''");
addColumn('users','human_evidence',"TEXT NOT NULL DEFAULT ''");
addColumn('bottles','revealed_at','INTEGER');
addColumn('bottles','claim_mode',"TEXT NOT NULL DEFAULT 'mystery'");
addColumn('previews','match_mode',"TEXT NOT NULL DEFAULT 'mystery'");
db.exec("CREATE TABLE IF NOT EXISTS mystery_consents(visitor TEXT PRIMARY KEY,version TEXT NOT NULL,accepted_at INTEGER NOT NULL)");
db.exec("UPDATE bottles SET revealed_at=(SELECT MIN(l.created) FROM letters l WHERE l.bottle=bottles.id AND l.first_reply=1 AND l.status='approved') WHERE revealed_at IS NULL AND state IN ('RETURNED_TO_AUTHOR','CORRESPONDING','CLOSED') AND EXISTS(SELECT 1 FROM letters l WHERE l.bottle=bottles.id AND l.first_reply=1 AND l.status='approved')");


export const q=(sql,...p)=>db.prepare(sql).get(...p);
export const all=(sql,...p)=>db.prepare(sql).all(...p);
export const run=(sql,...p)=>db.prepare(sql).run(...p);
export const tx=(fn)=>{db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r}catch(e){db.exec('ROLLBACK');throw e}};
