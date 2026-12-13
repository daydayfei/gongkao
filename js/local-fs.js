// =========================================================================
// 公考通 · 本地文件系统适配层 (js/local-fs.js)
// 基于 File System Access API + IndexedDB 持久化根目录句柄
// 做好接口抽象，便于未来无缝替换为云端对象存储或网盘接口
// =========================================================================

(function () {
    const IDB_NAME = 'gongkaotong_local_fs_db';
    const IDB_VERSION = 1;
    const STORE_NAME = 'fsHandles';
    const ROOT_KEY = 'workspaceRoot';

    const ALLOWED_EXTS = new Set(['srt', 'vtt', 'txt', 'md', 'pdf', 'pptx']);

    let _rootHandle = null;

    function isSupported() {
        return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
    }

    function openHandlesDb() {
        return new Promise((resolve, reject) => {
            if (typeof indexedDB === 'undefined') {
                reject(new Error('IndexedDB 不可用'));
                return;
            }
            const req = indexedDB.open(IDB_NAME, IDB_VERSION);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME);
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error('打开 IndexedDB 失败'));
        });
    }

    async function saveRootHandleToIdb(handle) {
        try {
            const db = await openHandlesDb();
            await new Promise((resolve, reject) => {
                const tx = db.transaction(STORE_NAME, 'readwrite');
                tx.objectStore(STORE_NAME).put(handle, ROOT_KEY);
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error);
            });
            db.close();
        } catch (e) {
            console.warn('保存目录句柄至 IndexedDB 失败:', e);
        }
    }

    async function loadRootHandleFromIdb() {
        try {
            const db = await openHandlesDb();
            const handle = await new Promise((resolve, reject) => {
                const tx = db.transaction(STORE_NAME, 'readonly');
                const req = tx.objectStore(STORE_NAME).get(ROOT_KEY);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => reject(req.error);
            });
            db.close();
            return handle;
        } catch (e) {
            return null;
        }
    }

    async function pickWorkspaceRoot() {
        if (!isSupported()) {
            throw new Error('当前浏览器不支持本地文件夹访问，请使用桌面端 Chrome 或 Edge');
        }
        const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
        _rootHandle = handle;
        await saveRootHandleToIdb(handle);
        return { status: 'granted', name: handle.name, handle };
    }

    async function restoreWorkspaceRoot() {
        if (!isSupported()) {
            return { status: 'unsupported', name: '' };
        }
        const handle = await loadRootHandleFromIdb();
        if (!handle) {
            return { status: 'none', name: '' };
        }
        try {
            const perm = await handle.queryPermission({ mode: 'readwrite' });
            if (perm === 'granted') {
                _rootHandle = handle;
                return { status: 'granted', name: handle.name, handle };
            }
            // 'prompt' 或 'denied'：由用户点击按钮触发 requestPermission
            return { status: 'prompt', name: handle.name, handle };
        } catch (e) {
            return { status: 'none', name: '' };
        }
    }

    async function requestStoredRootPermission() {
        if (!isSupported()) {
            return { status: 'unsupported', name: '' };
        }
        const handle = await loadRootHandleFromIdb();
        if (!handle) return pickWorkspaceRoot();
        const perm = await handle.requestPermission({ mode: 'readwrite' });
        if (perm === 'granted') {
            _rootHandle = handle;
            return { status: 'granted', name: handle.name, handle };
        }
        return { status: 'denied', name: handle.name };
    }

    function getRootHandle() {
        return _rootHandle;
    }

    function getRootName() {
        return _rootHandle ? _rootHandle.name : '';
    }

    function ensureConnected() {
        if (!_rootHandle) throw new Error('尚未连接本地工作区目录');
        return _rootHandle;
    }

    function sanitizePathParts(relPath) {
        return String(relPath || '')
            .replace(/\\/g, '/')
            .split('/')
            .map(s => s.trim())
            .filter(s => s && s !== '.' && s !== '..');
    }

    async function getSubDir(baseDir, parts, create = false) {
        let cur = baseDir;
        for (const p of parts) {
            cur = await cur.getDirectoryHandle(p, { create });
        }
        return cur;
    }

    async function getTeacherDir(folderName, create = false) {
        const root = ensureConnected();
        return await root.getDirectoryHandle(folderName, { create });
    }

    async function readText(folderName, relPath) {
        const teacherDir = await getTeacherDir(folderName, false);
        const parts = sanitizePathParts(relPath);
        if (parts.length === 0) throw new Error('无效文件路径');
        const fileName = parts.pop();
        const dir = parts.length > 0 ? await getSubDir(teacherDir, parts, false) : teacherDir;
        const fh = await dir.getFileHandle(fileName, { create: false });
        const file = await fh.getFile();
        return await file.text();
    }

    async function readTextOptional(folderName, relPath) {
        try {
            return await readText(folderName, relPath);
        } catch (e) {
            return null;
        }
    }

    async function writeText(folderName, relPath, content) {
        const teacherDir = await getTeacherDir(folderName, true);
        const parts = sanitizePathParts(relPath);
        if (parts.length === 0) throw new Error('无效文件路径');
        const fileName = parts.pop();
        const dir = parts.length > 0 ? await getSubDir(teacherDir, parts, true) : teacherDir;
        const fh = await dir.getFileHandle(fileName, { create: true });
        const writable = await fh.createWritable();
        await writable.write(String(content ?? ''));
        await writable.close();
        return true;
    }

    async function readFileBlob(folderName, relPath) {
        const teacherDir = await getTeacherDir(folderName, false);
        const parts = sanitizePathParts(relPath);
        if (parts.length === 0) throw new Error('无效文件路径');
        const fileName = parts.pop();
        const dir = parts.length > 0 ? await getSubDir(teacherDir, parts, false) : teacherDir;
        const fh = await dir.getFileHandle(fileName, { create: false });
        return await fh.getFile();
    }

    async function deleteFile(folderName, relPath) {
        const teacherDir = await getTeacherDir(folderName, false);
        const parts = sanitizePathParts(relPath);
        if (parts.length === 0) return false;
        const fileName = parts.pop();
        const dir = parts.length > 0 ? await getSubDir(teacherDir, parts, false) : teacherDir;
        await dir.removeEntry(fileName, { recursive: false });
        return true;
    }

    async function createTeacherFolder(folderName, meta = {}) {
        const cleanName = String(folderName || '').replace(/[\\/:*?"<>|]/g, '_').trim();
        if (!cleanName) throw new Error('文件夹名称不能为空');
        const teacherDir = await getTeacherDir(cleanName, true);
        const wsDir = await teacherDir.getDirectoryHandle('_workspace', { create: true });
        await wsDir.getDirectoryHandle('chapter_skills', { create: true });
        await wsDir.getDirectoryHandle('parsed_pdf', { create: true });

        const existingMetaRaw = await readTextOptional(cleanName, '_workspace/meta.json');
        let mergedMeta = {
            teacherId: meta.teacherId || ('teacher_local_' + Date.now()),
            name: meta.name || cleanName,
            domain: meta.domain || 'xingce',
            module: meta.module || '',
            desc: meta.desc || '',
            createdAt: Date.now(),
            updatedAt: Date.now()
        };
        if (existingMetaRaw) {
            try {
                mergedMeta = { ...JSON.parse(existingMetaRaw), ...meta, updatedAt: Date.now() };
            } catch (e) {}
        }
        await writeText(cleanName, '_workspace/meta.json', JSON.stringify(mergedMeta, null, 2));
        return { folderName: cleanName, meta: mergedMeta };
    }

    function getExt(name) {
        const idx = String(name || '').lastIndexOf('.');
        return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
    }

    function getBaseName(name) {
        const idx = String(name || '').lastIndexOf('.');
        return idx >= 0 ? name.slice(0, idx) : String(name || '');
    }

    function getFileKind(ext) {
        if (['srt', 'vtt', 'txt', 'md'].includes(ext)) return 'subtitle';
        if (ext === 'pdf') return 'pdf';
        if (ext === 'pptx') return 'ppt';
        return 'other';
    }

    async function listWorkspaceFiles(folderName, subDir) {
        const out = [];
        try {
            const teacherDir = await getTeacherDir(folderName, false);
            const parts = sanitizePathParts(subDir);
            const dir = await getSubDir(teacherDir, parts, false);
            for await (const [name, handle] of dir.entries()) {
                if (handle.kind !== 'file') continue;
                const file = await handle.getFile();
                out.push({
                    name,
                    relPath: `${parts.join('/')}/${name}`,
                    size: file.size,
                    lastModified: file.lastModified
                });
            }
        } catch (e) {
            return [];
        }
        out.sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0));
        return out;
    }

    async function scanTeacherFolder(folderName) {
        const teacherDir = await getTeacherDir(folderName, false);

        // 读取已存在的章节 Skill 与 PDF 解析缓存集合，用于状态标记
        const skillFiles = await listWorkspaceFiles(folderName, '_workspace/chapter_skills');
        const parsedFiles = await listWorkspaceFiles(folderName, '_workspace/parsed_pdf');
        const skillNameSet = new Set(skillFiles.map(f => f.name));
        const parsedNameSet = new Set(parsedFiles.map(f => f.name));

        const results = [];
        async function walk(dirHandle, prefix) {
            for await (const [name, handle] of dirHandle.entries()) {
                if (name.startsWith('.') || name === '_workspace') continue;
                const rel = prefix ? `${prefix}/${name}` : name;
                if (handle.kind === 'directory') {
                    await walk(handle, rel);
                } else if (handle.kind === 'file') {
                    const ext = getExt(name);
                    if (!ALLOWED_EXTS.has(ext)) continue;
                    const file = await handle.getFile();
                    const base = getBaseName(name);
                    const safeBase = base.replace(/[\\/:*?"<>|]/g, '_');
                    const skillFileName = `${safeBase}_skill.md`;
                    const parsedTextName = `${safeBase}_text.json`;
                    const parsedQName = `${safeBase}_questions.json`;

                    const hasSkill = skillNameSet.has(skillFileName);
                    const hasParsedText = parsedNameSet.has(parsedTextName);
                    const hasParsedQuestions = parsedNameSet.has(parsedQName);

                    let status = 'pending';
                    if (hasSkill) status = 'skill_done';
                    else if (hasParsedText || hasParsedQuestions) status = 'parsed';

                    results.push({
                        name,
                        baseName: safeBase,
                        relPath: rel,
                        ext,
                        kind: getFileKind(ext),
                        size: file.size,
                        lastModified: file.lastModified,
                        status,
                        hasSkill,
                        hasParsedText,
                        hasParsedQuestions,
                        skillRelPath: `_workspace/chapter_skills/${skillFileName}`,
                        parsedTextRelPath: `_workspace/parsed_pdf/${parsedTextName}`,
                        parsedQuestionsRelPath: `_workspace/parsed_pdf/${parsedQName}`
                    });
                }
            }
        }

        await walk(teacherDir, '');
        results.sort((a, b) => a.relPath.localeCompare(b.relPath, 'zh-CN'));
        return {
            files: results,
            skillFiles,
            parsedFiles
        };
    }

    async function listTeacherFolders() {
        const root = ensureConnected();
        const folders = [];
        for await (const [name, handle] of root.entries()) {
            if (handle.kind !== 'directory') continue;
            if (name.startsWith('.') || name.startsWith('_')) continue;

            let meta = null;
            const metaRaw = await readTextOptional(name, '_workspace/meta.json');
            if (metaRaw) {
                try { meta = JSON.parse(metaRaw); } catch (e) {}
            }
            const masterSkillRaw = await readTextOptional(name, '_workspace/master_skill.md');
            const hasMasterSkill = Boolean(masterSkillRaw && masterSkillRaw.trim());

            let fileCount = 0;
            try {
                const scan = await scanTeacherFolder(name);
                fileCount = scan.files.length;
            } catch (e) {}

            folders.push({
                folderName: name,
                meta,
                teacherId: (meta && meta.teacherId) || '',
                displayName: (meta && meta.name) || name,
                domain: (meta && meta.domain) || 'xingce',
                module: (meta && meta.module) || '',
                desc: (meta && meta.desc) || '',
                fileCount,
                hasMasterSkill
            });
        }
        folders.sort((a, b) => a.displayName.localeCompare(b.displayName, 'zh-CN'));
        return folders;
    }

    async function copyFilesToTeacherFolder(folderName, fileList) {
        const teacherDir = await getTeacherDir(folderName, true);
        const copied = [];
        const arr = Array.from(fileList || []);
        for (const file of arr) {
            if (!file || !file.name) continue;
            const fh = await teacherDir.getFileHandle(file.name, { create: true });
            const writable = await fh.createWritable();
            await writable.write(file);
            await writable.close();
            copied.push(file.name);
        }
        return copied;
    }

    window.GKTLocalFS = {
        isSupported,
        pickWorkspaceRoot,
        restoreWorkspaceRoot,
        requestStoredRootPermission,
        getRootHandle,
        getRootName,
        listTeacherFolders,
        createTeacherFolder,
        scanTeacherFolder,
        listWorkspaceFiles,
        copyFilesToTeacherFolder,
        readText,
        readTextOptional,
        writeText,
        readFileBlob,
        deleteFile,
        getExt,
        getBaseName
    };
})();
