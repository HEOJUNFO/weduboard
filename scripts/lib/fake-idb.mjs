// 极简 IndexedDB 模拟（仅供 Node 下验证启动链）：实现规范中的「连接队列」语义——
// 同名数据库的 open 请求按顺序处理；升级时向其他连接派发 versionchange，若仍有连接未关闭则
// 只对「正在升级的那个请求」派发 blocked，排在其后的请求不会收到任何事件，只能等待。
const later = (fn) => setTimeout(fn, 0);

class Req {
  constructor() { this.result = undefined; this.error = null; this.onsuccess = null; this.onerror = null; }
  _ok(v) { this.result = v; this.onsuccess?.({ target: this }); }
  _err(e) { this.error = e; this.onerror?.({ target: this }); }
}

class Store {
  constructor(def) { this.def = def; }
  _key(v, k) { return this.def.keyPath ? v[this.def.keyPath] : k; }
  _op(tx, fn) { const r = new Req(); tx._pending++; later(() => { try { r._ok(fn()); } catch (e) { r._err(e); } tx._done(); }); return r; }
}

class Tx {
  constructor(conn, name, mode) {
    this.conn = conn; this.name = name; this.mode = mode; this._pending = 0; this.error = null;
    this.oncomplete = null; this.onerror = null; this.onabort = null;
    later(() => this._check());
  }
  objectStore(name) {
    const def = this.conn._db.stores.get(name);
    if (!def) throw Object.assign(new Error(`NotFoundError: ${name}`), { name: 'NotFoundError' });
    const s = new Store(def);
    const data = def.data;
    const self = this;
    const w = () => { if (self.mode !== 'readwrite') throw new Error('ReadOnlyError'); self.conn._db.writes++; };
    return {
      get: (k) => s._op(this, () => (data.has(k) ? structuredClone(data.get(k)) : undefined)),
      getAll: () => s._op(this, () => [...data.values()].map((v) => structuredClone(v))),
      getAllKeys: () => s._op(this, () => [...data.keys()]),
      put: (v, k) => s._op(this, () => { w(); const key = s._key(v, k); data.set(key, structuredClone(v)); return key; }),
      delete: (k) => s._op(this, () => { w(); data.delete(k); }),
      clear: () => s._op(this, () => { w(); data.clear(); }),
    };
  }
  _done() { this._pending--; later(() => this._check()); }
  _check() { if (this._pending === 0 && !this._fin) { this._fin = true; this.oncomplete?.({}); } }
}

class Conn {
  constructor(db, version) { this._db = db; this.version = version; this.closed = false; this.onversionchange = null; this.onclose = null; }
  get objectStoreNames() { const n = [...this._db.stores.keys()]; return { contains: (x) => n.includes(x), length: n.length }; }
  createObjectStore(name, opts = {}) { this._db.stores.set(name, { keyPath: opts.keyPath, data: new Map() }); return {}; }
  transaction(name, mode = 'readonly') {
    if (this.closed) throw Object.assign(new Error('InvalidStateError: The database connection is closing.'), { name: 'InvalidStateError' });
    return new Tx(this, name, mode);
  }
  close() { if (this.closed) return; this.closed = true; this._db.conns.delete(this); this._db._recheck?.(); }
}

export function createFakeIndexedDB() {
  const dbs = new Map();
  const get = (name) => {
    if (!dbs.has(name)) dbs.set(name, { version: 0, stores: new Map(), conns: new Set(), queue: Promise.resolve(), writes: 0, opens: 0 });
    return dbs.get(name);
  };
  const factory = {
    _dbs: dbs,
    _get: get,
    open(name, version = 1) {
      const db = get(name);
      const req = new Req();
      req.onupgradeneeded = null; req.onblocked = null; req.transaction = null;
      db.queue = db.queue.then(() => new Promise((done) => {
        db.opens++;
        if (version < db.version) { later(() => { req._err(Object.assign(new Error('VersionError'), { name: 'VersionError' })); done(); }); return; }
        const finish = () => {
          const c = new Conn(db, version);
          db.conns.add(c);
          if (version > db.version) {
            db.version = version;
            req.result = c;
            req.onupgradeneeded?.({ oldVersion: 0, newVersion: version, target: req });
          }
          later(() => { req._ok(c); done(); });
        };
        if (version > db.version && db.conns.size) {
          for (const c of [...db.conns]) later(() => c.onversionchange?.({ oldVersion: db.version, newVersion: version }));
          later(() => {
            if (!db.conns.size) return finish();
            req.onblocked?.({});
            db._recheck = () => { if (!db.conns.size) { db._recheck = null; finish(); } };
          });
        } else later(finish);
      }));
      return req;
    },
  };
  return factory;
}

/** 直接以 v1 结构写入数据（模拟老师已有的旧版本数据）并返回一个未处理 versionchange 的旧连接。 */
export function seedV1(factory, name, { boards = [], meta = {} } = {}) {
  const db = factory._get(name);
  db.version = 1;
  db.stores.set('boards', { keyPath: 'id', data: new Map(boards.map((b) => [b.id, structuredClone(b)])) });
  db.stores.set('snapshots', { data: new Map() });
  db.stores.set('meta', { data: new Map(Object.entries(meta)) });
  const old = new Conn(db, 1);
  db.conns.add(old);
  return old;
}
