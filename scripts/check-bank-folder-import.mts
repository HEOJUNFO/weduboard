// 题库文件夹批量 AI 导入与断点续读全链路自动化验证：
// 覆盖 SQLite v12→v13 迁移、目录扫描与元数据推断、MD+本地图/JSON/DOCX(OMML+内嵌图)/PDF/图片解析、
// 分块级断点续读、崩溃自愈、增量重扫跳过、内容指纹去重、浏览器上传模式与整批撤销。
// 全部使用临时目录与 Mock AI 提取器，不触碰 data/，不联网。
// 用法：npm run check:bank-folder
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';

const tmp = mkdtempSync(join(tmpdir(), 'wb-folder-imp-'));
process.env.WEDUBOARD_DB_PATH = join(tmp, 'test.sqlite');
process.env.WEDUBOARD_ACCESS_CODES = '';
process.env.LOG_LEVEL = 'silent';

const srv = (p: string) => new URL(`../server/src/${p}`, import.meta.url).href;

let n = 0;
const ok = (name: string) => console.log(`✔ ${++n}. ${name}`);

const { openDatabase, schemaVersion, SCHEMA_VERSION } = await import(srv('storage/sqlite.ts'));
const { Repo } = await import(srv('storage/repo.ts'));
const { ApiError } = await import(srv('errors.ts'));
const { isLikelyTextOnlyModel } = await import(srv('harness/modelRouter.ts'));
const { isVisionRejectionMessage } = await import(srv('llm.ts'));
const { scanLocalFolder, inferMetaFromRelPath } = await import(srv('bankImport/scan.ts'));
const {
  normalizeFigureBox,
  extractEmbeddedRasterFromMetafile,
  convertToWebImageSync,
  cropImageRegions,
} = await import(srv('bankImport/imageUtils.ts'));
const {
  detectColumnSplitX,
  detectDiagramBoxesFromGrayscale,
  buildLayoutAndAnnotatedText,
  injectFigureAnchorsIntoPdfText,
} = await import(srv('bankImport/localOcr.ts'));
const { attachCroppedFiguresToItems } = await import(srv('bankImport/imageFigures.ts'));
const { parseDocxBuffer } = await import(srv('bankImport/parsers/docx.ts'));
const { extractPdfTextPureJs } = await import(srv('bankImport/parsers/pdf.ts'));
const { BankFolderImportManager, buildDefaultImportConfig } = await import(srv('bankImport/runner.ts'));
const { registerBankFolderImport } = await import(srv('routes/bankFolderImport.ts'));
const Fastify = (await import('fastify')).default;

// 最小 1x1 合法 PNG
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082',
  'hex',
);

/** 生成最小合法 ZIP（用于构建测试 .docx） */
function makeZip(files: Record<string, Uint8Array | string>): Uint8Array {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
    const comp = deflateRawSync(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt32LE(0, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return new Uint8Array(Buffer.concat([...localParts, cdBuf, eocd]));
}

/** 生成最小合法文字 PDF */
function makeMinimalTextPdf(text: string): Uint8Array {
  const esc = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const stream = `BT /F1 12 Tf 72 720 Td (${esc}) Tj ET`;
  const pdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length ${Buffer.byteLength(stream, 'latin1')} >>
stream
${stream}
endstream
endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
trailer << /Root 1 0 R >>
%%EOF`;
  return new Uint8Array(Buffer.from(pdf, 'latin1'));
}

try {
  // 1. SQLite v12 -> v13 迁移保留旧题并自动回填 content_hash
  {
    const dbPath = join(tmp, 'mig13.sqlite');
    const db12 = openDatabase(dbPath, { upTo: 12 });
    assert.equal(schemaVersion(db12), 12);
    db12
      .prepare(
        `INSERT INTO bank_questions (id, origin, subject, grade, type, difficulty, stem, reviewed, tags_json, source_json, question_json, usage_count, created_at, updated_at)
         VALUES ('bk_pre', 'own', 'physics', '八年级', '计算', '中等', '求匀速直线运动速度', 1, '[]', '{}', '{"type":"计算","stem":"求匀速直线运动速度","options":[]}', 0, 1, 1)`,
      )
      .run();
    db12.close();

    const db13 = openDatabase(dbPath);
    assert.equal(schemaVersion(db13), SCHEMA_VERSION);
    assert.ok(SCHEMA_VERSION >= 13);
    const row = db13.prepare("SELECT content_hash FROM bank_questions WHERE id = 'bk_pre'").get() as { content_hash: string };
    assert.ok(row.content_hash.length === 32, '应为既有题目回填 32 位 content_hash');
    db13.close();
    ok('SQLite v12 → v13 迁移：建表成功并自动回填既有题目的 content_hash');
  }

  // 2. 路径元数据推断与文件夹扫描（含 Markdown 配图去噪与临时文件过滤）
  const sampleDir = join(tmp, '物理八年级题库');
  const ch1Dir = join(sampleDir, '01_机械运动');
  const imgDir = join(ch1Dir, 'images');
  const ch2Dir = join(sampleDir, '02_力学基础');
  mkdirSync(imgDir, { recursive: true });
  mkdirSync(ch2Dir, { recursive: true });

  writeFileSync(join(imgDir, 'fig1.png'), TINY_PNG);
  writeFileSync(
    join(ch1Dir, '01_测量.md'),
    `# 第一节 长度测量\n\n1. 如图所示，刻度尺的分度值是 1 mm。${'补充题干背景说明文字。'.repeat(180)}\n![刻度尺](images/fig1.png)\n答案：1 mm\n\n---\n\n` +
      `2. ${'一列长 200 m 的火车以 20 m/s 匀速通过大桥，'.repeat(110)}求桥长。\n答案：800 m\n`,
  );
  writeFileSync(join(ch1Dir, '~$临时锁文件.docx'), 'lock');
  writeFileSync(join(ch1Dir, '.DS_Store'), 'junk');
  writeFileSync(join(ch2Dir, 'standalone_exam.png'), TINY_PNG);
  writeFileSync(
    join(ch2Dir, 'already_structured.json'),
    JSON.stringify([
      {
        type: '单选',
        stem: '国际单位制中力的单位是（ ）',
        options: [
          { label: 'A', text: '牛顿' },
          { label: 'B', text: '千克' },
          { label: 'C', text: '米' },
          { label: 'D', text: '秒' },
        ],
        answer: 'A',
        explanation: '力的国际单位是牛顿（N）。',
        knowledgePoints: ['力的概念'],
      },
    ]),
  );

  // 构建带 OMML 分式公式 + 内嵌 PNG 的 .docx
  const docxXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p><w:r><w:t>1. 已知速度公式 </w:t></w:r><m:oMath><m:r><m:t>v=</m:t></m:r><m:f><m:num><m:r><m:t>s</m:t></m:r></m:num><m:den><m:r><m:t>t</m:t></m:r></m:den></m:f></m:oMath><w:r><w:t>，如图所示。</w:t></w:r></w:p>
    <w:p><w:r><a:blip r:embed="rId1"/></w:r></w:p>
    <w:p><w:r><w:t>答案：v = s/t</w:t></w:r></w:p>
  </w:body>
</w:document>`;
  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
</Relationships>`;
  const docxBuf = makeZip({
    'word/document.xml': docxXml,
    'word/_rels/document.xml.rels': relsXml,
    'word/media/image1.png': TINY_PNG,
  });
  writeFileSync(join(ch2Dir, 'word_sample.docx'), docxBuf);

  // 构建文字型 PDF
  const pdfBuf = makeMinimalTextPdf('1. A car travels 120 m in 6 s. Find its speed v in m/s. Answer: 20 m/s. Formula v = s / t.');
  writeFileSync(join(ch2Dir, 'kinematics.pdf'), pdfBuf);

  {
    const meta = inferMetaFromRelPath('01_机械运动/01_测量.md', '物理八年级题库');
    assert.equal(meta.subject, 'physics');
    assert.equal(meta.grade, '八年级');
    assert.deepEqual(meta.tags, ['机械运动']);

    const scanned = scanLocalFolder(sampleDir);
    assert.equal(scanned.embeddedImageCount, 1, 'Markdown 引用的 images/fig1.png 应自动排除出独立识图列表');
    const types = scanned.files.map((f: { fileType: string }) => f.fileType).sort();
    assert.deepEqual(types, ['docx', 'image', 'json', 'markdown', 'pdf']);
    ok('文件夹递归扫描：过滤临时/隐藏文件、Markdown 本地配图去噪、全 5 类格式识别与目录元数据推断');
  }

  // 3. 验证 DOCX OMML 公式 + 嵌入图解析 & 纯 JS PDF 文本提取
  const db = openDatabase(join(tmp, 'run.sqlite'));
  const repo = new Repo(db);
  {
    const parsedDocx = parseDocxBuffer(docxBuf, { repo });
    assert.equal(parsedDocx.chunks.length, 1);
    assert.ok(parsedDocx.chunks[0].includes('$v=\\frac{s}{t}$'), `DOCX OMML 应转为 LaTeX，实际：${parsedDocx.chunks[0]}`);
    assert.ok(parsedDocx.chunks[0].includes('[图:fig_1]'), 'DOCX 内嵌图应插入 [图:fig_1] 锚点');
    assert.equal(parsedDocx.figures.size, 1);
    assert.ok(repo.getAsset(parsedDocx.figures.get('fig_1').assetId), 'DOCX 内嵌图应落盘到 SQLite assets');

    const pdfPages = extractPdfTextPureJs(pdfBuf);
    assert.equal(pdfPages.length, 1);
    assert.ok(pdfPages[0].text.includes('120 m'), '纯 JS PDF 解析器应正确提取文字流');
    ok('DOCX（OMML 分式公式 + 内嵌图片落盘）与 PDF 纯 JS 文本提取验证通过');
  }

  // 4. 全流程断点续读 + 崩溃自愈 + 去重 + 增量重扫 + 一键撤销
  {
    let textCalls = 0;
    let failOnceOnSecondChunk = true;
    const calledChunks = new Set<string>();

    const mockExtractor = {
      async extractFromTextChunk(input: { relPath: string; chunkIndex: number; availableFigureRefs: string[] }) {
        textCalls++;
        const key = `${input.relPath}#${input.chunkIndex}`;
        // 模拟大文件第 2 个 chunk 发生网络中断，测试文件内分块级断点续读
        if (input.relPath.endsWith('01_测量.md') && input.chunkIndex === 1 && failOnceOnSecondChunk) {
          failOnceOnSecondChunk = false;
          throw new Error('模拟中途断网');
        }
        assert.ok(!calledChunks.has(key), `断点续读不应重复调用已完成的块：${key}`);
        calledChunks.add(key);

        return [
          {
            type: '解答',
            stem: `来自 ${input.relPath} 第 ${input.chunkIndex + 1} 块的题目${input.availableFigureRefs.length ? '（如图）' : ''}`,
            options: [],
            answer: '20 m/s',
            answerFromSource: true,
            explanation: '解析略',
            knowledgePoints: ['匀速直线运动'],
            difficulty: '中等',
            grade: '八年级',
            subject: 'physics',
            needsFigure: false,
            figureRef: input.availableFigureRefs[0],
            checks: [],
          },
        ];
      },
      async extractFromImage() {
        return [
          {
            type: '单选',
            stem: '国际单位制中力的单位是（ ）', // 刻意与 JSON 里重复，验证跨文件去重
            options: [
              { label: 'A', text: '牛顿' },
              { label: 'B', text: '千克' },
              { label: 'C', text: '米' },
              { label: 'D', text: '秒' },
            ],
            answer: 'A',
            answerFromSource: true,
            explanation: '牛顿',
            knowledgePoints: ['力的概念'],
            difficulty: '基础',
            grade: '八年级',
            subject: 'physics',
            needsFigure: false,
            checks: [],
          },
          {
            type: '计算',
            stem: '图片识别新题：质量 2 kg 的物体所受重力是多少？',
            options: [],
            answer: '20 N',
            answerFromSource: false,
            explanation: 'G = mg = 20 N',
            knowledgePoints: ['重力'],
            difficulty: '基础',
            grade: '八年级',
            subject: 'physics',
            needsFigure: false,
            checks: [],
          },
        ];
      },
    };

    const app = Fastify({ logger: false });
    const manager = registerBankFolderImport(app, repo, { extractor: mockExtractor as never, skipModelCheck: true });

    // 4a. 扫描本地文件夹
    const scanRes = await app.inject({
      method: 'POST',
      url: '/api/bank/import-jobs/scan',
      payload: {
        mode: 'local_dir',
        rootPath: sampleDir,
        config: { subject: 'physics', grade: '八年级', difficulty: '中等', concurrency: 1 },
      },
    });
    assert.equal(scanRes.statusCode, 200);
    const scannedJob = scanRes.json() as { job: { id: string; stats: { totalFiles: number } }; items: { id: string; relPath: string }[] };
    assert.equal(scannedJob.job.stats.totalFiles, 5);
    const jobId = scannedJob.job.id;

    // 4b. 首次启动：01_测量.md 有 2 个 chunk，第 1 块成功落库，第 2 块模拟失败；其余 4 个文件继续完成
    const startRes = await app.inject({ method: 'POST', url: `/api/bank/import-jobs/${jobId}/start`, payload: {} });
    assert.equal(startRes.statusCode, 200);
    await manager.waitForIdle(jobId);

    const midDetail = (await app.inject({ method: 'GET', url: `/api/bank/import-jobs/${jobId}` })).json() as {
      job: { status: string; stats: { doneFiles: number; failedFiles: number; duplicateQuestions: number; importedQuestions: number } };
      items: { id: string; relPath: string; status: string; chunkDone: number; chunkTotal: number }[];
    };
    assert.equal(midDetail.job.stats.doneFiles, 4);
    assert.equal(midDetail.job.stats.failedFiles, 1);
    assert.equal(midDetail.job.stats.duplicateQuestions, 1, '图片与 JSON 中的重复题应自动去重跳过');

    const failedMd = midDetail.items.find((i) => i.relPath.endsWith('01_测量.md'))!;
    assert.equal(failedMd.status, 'failed');
    assert.equal(failedMd.chunkDone, 1, '失败前已完成的第 1 块断点必须已持久化');
    assert.equal(failedMd.chunkTotal, 2);

    // 4c. 模拟软件崩溃：强行把任务置为 running、文件置为 processing，再用新 Manager 启动自愈
    repo.updateBankImportJob(jobId, { status: 'running' });
    repo.updateBankImportItem(failedMd.id, { status: 'processing' });
    const recoveredCount = repo.recoverInterruptedImportJobs();
    assert.equal(recoveredCount, 1);
    assert.equal(repo.getBankImportJob(jobId)?.status, 'paused');
    assert.equal(repo.getBankImportItem(failedMd.id)?.status, 'pending');
    assert.equal(repo.getBankImportItem(failedMd.id)?.chunkDone, 1, '崩溃自愈后仍保留 chunkDone = 1');

    // 4d. 从断点续跑：应直接从 01_测量.md 第 2 块开始，且不重跑第 1 块及其他 4 个已完成文件
    const resumeRes = await app.inject({ method: 'POST', url: `/api/bank/import-jobs/${jobId}/start`, payload: {} });
    assert.equal(resumeRes.statusCode, 200);
    await manager.waitForIdle(jobId);

    const finalDetail = (await app.inject({ method: 'GET', url: `/api/bank/import-jobs/${jobId}` })).json() as {
      job: { status: string; stats: { doneFiles: number; failedFiles: number; importedQuestions: number } };
      items: { relPath: string; status: string; chunkDone: number; chunkTotal: number }[];
    };
    assert.equal(finalDetail.job.status, 'completed');
    assert.equal(finalDetail.job.stats.doneFiles, 5);
    assert.equal(finalDetail.job.stats.failedFiles, 0);
    assert.equal(finalDetail.job.stats.importedQuestions, 6, '总计入库 6 道不重复题（MD 2 + JSON 1 + IMG 1 + DOCX 1 + PDF 1）');

    // 校验 MD / DOCX 配图已正确绑定到题库题目上
    const batchQs = repo.listBank({ batchId: jobId, limit: 50 }).items;
    assert.equal(batchQs.length, 6);
    const mdQ1 = batchQs.find((q: { question: { stem: string } }) => q.question.stem.includes('01_测量.md 第 1 块'));
    assert.ok((mdQ1?.question?.figure as { image?: { assetId?: string } })?.image?.assetId, 'Markdown 配图应自动绑定到对应题目');
    const docxQ = batchQs.find((q: { question: { stem: string } }) => q.question.stem.includes('word_sample.docx'));
    assert.ok((docxQ?.question?.figure as { image?: { assetId?: string } })?.image?.assetId, 'DOCX 内嵌图应自动绑定到对应题目');
    assert.ok(mdQ1?.tags.includes('机械运动'), '目录名应自动作为章节标签');
    assert.ok(textCalls >= 4);
    ok('全格式批量编排 + 分块级断点续读 + 重启自愈 + 跨文件内容去重 + 自动配图绑定验证通过');

    // 4e. 增量重扫同一文件夹：所有未变动文件自动跳过；新增 1 个文件会被识别为 pending
    writeFileSync(join(ch1Dir, '02_新增题.txt'), '1. 一辆车速度为 10 m/s，5 s 走多少米？答案：50 m');
    const rescanRes = await app.inject({
      method: 'POST',
      url: '/api/bank/import-jobs/scan',
      payload: { mode: 'local_dir', rootPath: sampleDir, skipPreviouslyImported: true },
    });
    assert.equal(rescanRes.statusCode, 200);
    const rescanBody = rescanRes.json() as {
      job: { stats: { skippedFiles: number; pendingFiles: number } };
      scanMeta: { previouslyImportedCount: number };
    };
    assert.equal(rescanBody.scanMeta.previouslyImportedCount, 5);
    assert.equal(rescanBody.job.stats.skippedFiles, 5, '未改动历史文件应自动跳过');
    assert.equal(rescanBody.job.stats.pendingFiles, 1, '仅新增文件待处理');
    ok('增量重扫：自动按文件哈希跳过 5 个历史未改动文件，仅排队 1 个新增文件');

    // 4f. 浏览器上传模式测试
    const bScan = await app.inject({
      method: 'POST',
      url: '/api/bank/import-jobs/scan',
      payload: {
        mode: 'browser_upload',
        folderName: '浏览器目录',
        files: [{ relPath: '第一单元/demo.json', fileHash: 'hash_browser_1', fileSize: 120, mtimeMs: 1 }],
      },
    });
    assert.equal(bScan.statusCode, 200);
    const bBody = bScan.json() as { job: { id: string }; items: { id: string }[] };
    const bUp = await app.inject({
      method: 'POST',
      url: `/api/bank/import-jobs/${bBody.job.id}/upload-item`,
      payload: {
        itemId: bBody.items[0].id,
        contentBase64: Buffer.from(
          JSON.stringify([{ type: '填空', stem: '光在真空中的速度约为 ____ m/s。', answer: '3×10^8', knowledgePoints: ['光的传播'] }]),
          'utf8',
        ).toString('base64'),
      },
    });
    assert.equal(bUp.statusCode, 200);
    assert.equal(bUp.json().item.importedCount, 1);
    ok('浏览器目录上传模式（scan + upload-item）验证通过');

    // 4g. 一键撤销整批导入：清理 batchId 全部题目并保持其他批次题目完好
    const rbRes = await app.inject({ method: 'POST', url: `/api/bank/import-jobs/${jobId}/rollback`, payload: {} });
    assert.equal(rbRes.statusCode, 200);
    const rbBody = rbRes.json() as { deletedQuestions: number; job: { status: string } };
    assert.equal(rbBody.deletedQuestions, 6);
    assert.equal(rbBody.job.status, 'cancelled');
    assert.equal(repo.listBank({ batchId: jobId }).total, 0);
    assert.equal(repo.listBank({ batchId: bBody.job.id }).total, 1, '其他批次的题目不受撤销影响');
    ok('一键撤销整批导入：干净移除该批 6 道题目且不影响其他批次数据');

    // 4h. 导入中途取消：测试「保留已入库题目并放弃剩余文件」与「取消并撤回已入库题目」
    const cancelDir = join(tmp, 'cancel_test_dir');
    mkdirSync(cancelDir, { recursive: true });
    writeFileSync(join(cancelDir, '01_a.md'), '1. 取消测试题 A');
    writeFileSync(join(cancelDir, '02_b.md'), '1. 取消测试题 B');
    writeFileSync(join(cancelDir, '03_c.md'), '1. 取消测试题 C');

    let firstDoneResolve!: () => void;
    const firstDone = new Promise<void>((r) => {
      firstDoneResolve = r;
    });
    const slowExtractor = {
      async extractFromTextChunk(input: { relPath: string }, ctx: { signal: AbortSignal }) {
        if (input.relPath === '01_a.md') {
          setTimeout(() => firstDoneResolve(), 5);
          return [
            {
              type: '填空',
              stem: '取消测试保留题 A',
              options: [],
              answer: '1',
              answerFromSource: true,
              explanation: '略',
              knowledgePoints: ['测试'],
              difficulty: '基础',
              grade: '八年级',
              subject: 'physics',
              needsFigure: false,
              checks: [],
            },
          ];
        }
        // 第 2 个文件挂起，等待中途取消信号
        await new Promise<void>((_, reject) => {
          if (ctx.signal.aborted) return reject(new Error('ABORTED'));
          ctx.signal.addEventListener('abort', () => reject(new Error('ABORTED')), { once: true });
        });
        return [];
      },
      async extractFromImage() {
        return [];
      },
    };
    const appCancel = Fastify({ logger: false });
    registerBankFolderImport(appCancel, repo, { extractor: slowExtractor as never, skipModelCheck: true });

    const cScan = (
      await appCancel.inject({
        method: 'POST',
        url: '/api/bank/import-jobs/scan',
        payload: { mode: 'local_dir', rootPath: cancelDir, skipPreviouslyImported: false, config: { concurrency: 1 } },
      })
    ).json() as { job: { id: string } };
    await appCancel.inject({ method: 'POST', url: `/api/bank/import-jobs/${cScan.job.id}/start`, payload: {} });
    await firstDone;
    // 稍等第 1 题事务提交后发起「取消但保留已入库题目」
    await new Promise((r) => setTimeout(r, 30));
    const cKeepRes = await appCancel.inject({
      method: 'POST',
      url: `/api/bank/import-jobs/${cScan.job.id}/cancel`,
      payload: { rollback: false },
    });
    assert.equal(cKeepRes.statusCode, 200);
    const cKeep = cKeepRes.json() as { job: { status: string; stats: { doneFiles: number; pendingFiles: number; skippedFiles: number; importedQuestions: number } } };
    assert.equal(cKeep.job.status, 'cancelled');
    assert.equal(cKeep.job.stats.doneFiles, 1);
    assert.equal(cKeep.job.stats.pendingFiles, 0, '取消后剩余未处理文件应标记跳过，不再提示未完成');
    assert.equal(cKeep.job.stats.skippedFiles, 2);
    assert.equal(cKeep.job.stats.importedQuestions, 1, '已入库的 1 道题应保留');
    assert.equal(repo.listBank({ batchId: cScan.job.id }).total, 1);

    // 再测试「取消并撤回已入库题目」（rollback: true）
    const cRollbackRes = await appCancel.inject({
      method: 'POST',
      url: `/api/bank/import-jobs/${cScan.job.id}/cancel`,
      payload: { rollback: true },
    });
    assert.equal(cRollbackRes.statusCode, 200);
    assert.equal(cRollbackRes.json().deletedQuestions, 1);
    assert.equal(repo.listBank({ batchId: cScan.job.id }).total, 0);
    await appCancel.close();
    ok('导入中途取消：支持「停止并保留已入库题目」与「停止并撤回已入库题目」两种模式');

    await app.close();
  }

  // 5. 纯文本模型识图检测、figureBox 归一化、WMF/EMF 内嵌图提取与 DOCX AlternateContent 去重
  {
    assert.equal(isLikelyTextOnlyModel({ model: 'deepseek-flash', baseUrl: 'https://api.deepseek.com/v1' }), false);
    assert.equal(isLikelyTextOnlyModel({ model: 'deepseek-v4-pro', baseUrl: 'https://api.deepseek.com/v1' }), true);
    assert.equal(isLikelyTextOnlyModel({ model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com/v1' }), true);
    assert.equal(isLikelyTextOnlyModel({ model: 'deepseek-reasoner', baseUrl: 'https://api.deepseek.com/v1' }), true);
    assert.equal(isLikelyTextOnlyModel({ model: 'deepseek-ai/DeepSeek-R1', baseUrl: 'https://api.siliconflow.cn/v1' }), true);
    assert.equal(isLikelyTextOnlyModel({ model: 'qwen-vl-max', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }), false);
    assert.equal(isLikelyTextOnlyModel({ model: 'Qwen/Qwen2.5-VL-72B-Instruct', baseUrl: 'https://api.siliconflow.cn/v1' }), false);
    assert.equal(isLikelyTextOnlyModel({ model: 'google/gemini-2.5-flash', baseUrl: 'https://openrouter.ai/api/v1' }), false);
    assert.equal(isLikelyTextOnlyModel({ model: 'gpt-4o', baseUrl: 'https://api.openai.com/v1' }), false);
    assert.equal(
      isVisionRejectionMessage('Failed to deserialize the JSON body into the target type: messages[1]: unknown variant `image_url`'),
      true,
    );

    const b1 = normalizeFigureBox([20, 200, 120, 300]);
    assert.ok(b1 && Math.abs(b1.x - 0.02) < 1e-6 && Math.abs(b1.w - 0.1) < 1e-6);
    const b2 = normalizeFigureBox([0.1, 0.2, 0.4, 0.5]);
    assert.ok(b2 && Math.abs(b2.y - 0.2) < 1e-6 && Math.abs(b2.h - 0.3) < 1e-6);
    assert.equal(normalizeFigureBox([500, 500, 400, 600]), null);

    // WMF 包裹内嵌 PNG 提取
    const fakeWmf = new Uint8Array(Buffer.concat([Buffer.from([0xd7, 0xcd, 0xc6, 0x9a, 0, 0, 0, 0]), TINY_PNG]));
    const embedded = extractEmbeddedRasterFromMetafile(fakeWmf);
    assert.ok(embedded && embedded.kind === 'png', '应从 WMF 二进制中无依赖提取内嵌 PNG');
    const converted = convertToWebImageSync(fakeWmf, 'word/media/image1.wmf');
    assert.ok(converted && converted.mime === 'image/png', 'WMF 内嵌 PNG 应自动转换为浏览器可渲染图片');

    // DOCX mc:AlternateContent 去重（Choice 为无法转换的空 EMF，Fallback 为有效 PNG，应自动选取 Fallback 且不重复）
    const altXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:v="urn:schemas-microsoft-com:vml"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    <w:p>
      <w:r><w:t>18. 如下图，求正方形面积。</w:t></w:r>
      <mc:AlternateContent>
        <mc:Choice Requires="wps"><w:r><a:blip r:embed="rIdEmf"/></w:r></mc:Choice>
        <mc:Fallback><w:r><v:imagedata r:id="rIdPng"/></w:r></mc:Fallback>
      </mc:AlternateContent>
    </w:p>
  </w:body>
</w:document>`;
    const altRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdEmf" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/vec.emf"/>
  <Relationship Id="rIdPng" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/fallback.png"/>
</Relationships>`;
    const altDocx = makeZip({
      'word/document.xml': altXml,
      'word/_rels/document.xml.rels': altRels,
      'word/media/vec.emf': new Uint8Array([0x01, 0x00, 0x00, 0x00, ...new Array(44).fill(0)]),
      'word/media/fallback.png': TINY_PNG,
    });
    const parsedAlt = parseDocxBuffer(altDocx, { repo });
    assert.equal(parsedAlt.figures.size, 1, 'AlternateContent 应回退有效 PNG 且不重复插入');
    assert.equal((parsedAlt.chunks[0].match(/\[图:fig_\d+\]/g) ?? []).length, 1);
    ok('纯文本模型识别、figureBox 归一化、WMF/EMF 内嵌图提取与 DOCX AlternateContent 去重验证通过');
  }

  // 6. 纯 JS 双栏版面配图连通域检测与文字 PDF 锚点注入
  {
    const W = 200;
    const H = 160;
    const gray = new Uint8Array(W * H).fill(255);
    const drawRect = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          if (x === x0 || x === x1 || y === y0 || y === y1) gray[y * W + x] = 0;
        }
      }
    };
    // 中缝竖线（应自动过滤）
    for (let y = 0; y < H; y++) gray[y * W + 100] = 0;
    // 左栏配图（x: 10..45, y: 40..70）
    drawRect(10, 40, 45, 70);
    // 右栏配图（x: 112..160, y: 95..125）
    drawRect(112, 95, 160, 125);
    // 右上角评卷人得分框（应自动过滤）
    drawRect(106, 6, 134, 24);

    const mockLines = [
      // 左栏 6 行正文
      { text: '18. 如下图，4个圆形大小相等，求正方形面积。', conf: 0.9, x: 0.03, y: 0.12, w: 0.42, h: 0.04 },
      { text: 'A. 16cm²', conf: 0.9, x: 0.04, y: 0.50, w: 0.12, h: 0.04 },
      { text: 'B. 32cm²', conf: 0.9, x: 0.20, y: 0.50, w: 0.12, h: 0.04 },
      { text: '19. 一面靠墙围菜园。', conf: 0.9, x: 0.03, y: 0.62, w: 0.35, h: 0.04 },
      { text: '30分米', conf: 0.9, x: 0.12, y: 0.32, w: 0.05, h: 0.03 }, // 落在左栏图内的短标注
      { text: '第3页 共6页', conf: 0.9, x: 0.18, y: 0.92, w: 0.12, h: 0.03 },
      // 右栏 6 行正文
      { text: '评卷人 得分', conf: 0.9, x: 0.54, y: 0.05, w: 0.12, h: 0.04 },
      { text: '21. 直接写出得数。', conf: 0.9, x: 0.54, y: 0.22, w: 0.30, h: 0.04 },
      { text: '22. 用递等式计算。', conf: 0.9, x: 0.54, y: 0.34, w: 0.30, h: 0.04 },
      { text: '23. 解方程。', conf: 0.9, x: 0.54, y: 0.44, w: 0.25, h: 0.04 },
      { text: '24. 下图是一个长方体的展开图，求体积。', conf: 0.9, x: 0.54, y: 0.52, w: 0.42, h: 0.04 },
      { text: '第4页 共6页', conf: 0.9, x: 0.70, y: 0.92, w: 0.12, h: 0.03 },
    ];
    const splitX = detectColumnSplitX(mockLines);
    assert.ok(splitX !== null && splitX >= 0.45 && splitX <= 0.55, `应识别左右双栏中缝，实际：${splitX}`);
    const boxes = detectDiagramBoxesFromGrayscale(gray, W, H, mockLines, splitX);
    assert.equal(boxes.length, 2, `应精准检出左右两栏共 2 处配图（过滤中缝与评卷框），实际：${boxes.length}`);
    const layout = buildLayoutAndAnnotatedText(mockLines, boxes, splitX);
    assert.ok(layout.text.includes('[图:fig_1 图中标注:30分米]'), '左栏配图应附带图内短标注并插入正确位置');
    assert.ok(layout.text.includes('[图:fig_2]'), '右栏配图应按分栏顺序插入');

    const pdfAnchored = injectFigureAnchorsIntoPdfText(
      '18. 如下图，4个圆形大小相等。\nA. 16\n24. 下图是一个长方体的展开图。',
      layout.diagrams,
    );
    assert.ok(pdfAnchored.includes('18. 如下图，4个圆形大小相等。\n[图:fig_1'));
    assert.ok(pdfAnchored.includes('24. 下图是一个长方体的展开图。\n[图:fig_2]'));
    ok('双栏版面配图连通域检测、图内标注保留与文字 PDF 锚点注入验证通过');
  }

  // 7. DeepSeek 纯文本模型拒图拦截 + 本机 OCR 自动裁图兜底 + Vision 缺坐标混合补图
  {
    const ocrDir = join(tmp, 'deepseek_ocr_dir');
    mkdirSync(ocrDir, { recursive: true });
    writeFileSync(join(ocrDir, 'exam_page.png'), TINY_PNG);

    let sawOcrFlag = false;
    const textOnlyExtractor = {
      async extractFromImage() {
        throw new ApiError('VISION_NOT_SUPPORTED', '当前识图模型（deepseek-chat）不支持直接看图。', 400);
      },
      async extractFromTextChunk(input: { availableFigureRefs: string[]; ocrFallback?: boolean }) {
        sawOcrFlag = Boolean(input.ocrFallback);
        return [
          {
            type: '单选',
            stem: '如下图，4 个圆形半径为 2 cm，正方形面积是（ ）。',
            options: [
              { label: 'A', text: '16cm²' },
              { label: 'B', text: '32cm²' },
              { label: 'C', text: '64cm²' },
              { label: 'D', text: '8cm²' },
            ],
            answer: 'C',
            answerFromSource: true, // 即使模型标 true，OCR 兜底也会强制置为待核对
            explanation: '边长 8 cm，面积 64 cm²',
            knowledgePoints: ['正方形面积'],
            difficulty: '基础',
            grade: '六年级',
            subject: 'math',
            needsFigure: false,
            figureRef: input.availableFigureRefs[0],
            checks: [],
          },
        ];
      },
    };
    const fakeLocalAnalyzer = async () => ({
      width: 1024,
      height: 727,
      splitX: 0.5,
      lines: [],
      text: '18. 如下图，4 个圆形半径为 2 cm，正方形面积是（ ）。\n[图:fig_1]\nA. 16cm² B. 32cm² C. 64cm² D. 8cm²',
      diagrams: [
        {
          refKey: 'fig_1',
          rect: { x: 0.02, y: 0.2, w: 0.05, h: 0.07 },
          col: 0,
          labels: [],
          precedingText: '18. 如下图，4 个圆形半径为 2 cm',
          buf: TINY_PNG,
          width: 64,
          height: 64,
        },
      ],
      avgConfidence: 0.7,
    });

    const appOcr = Fastify({ logger: false });
    const mgrOcr = registerBankFolderImport(appOcr, repo, {
      extractor: textOnlyExtractor as never,
      skipModelCheck: true,
      localAnalyzer: fakeLocalAnalyzer,
    });

    // 7a. 未开启 localOcrFallback：纯文本模型报错，文件清晰标为 VISION_NOT_SUPPORTED
    const scan1 = (
      await appOcr.inject({
        method: 'POST',
        url: '/api/bank/import-jobs/scan',
        payload: {
          mode: 'local_dir',
          rootPath: ocrDir,
          skipPreviouslyImported: false,
          config: { subject: 'math', localOcrFallback: false, concurrency: 1 },
        },
      })
    ).json() as { job: { id: string } };
    await appOcr.inject({ method: 'POST', url: `/api/bank/import-jobs/${scan1.job.id}/start`, payload: {} });
    await mgrOcr.waitForIdle(scan1.job.id);
    const detail1 = (await appOcr.inject({ method: 'GET', url: `/api/bank/import-jobs/${scan1.job.id}` })).json() as {
      items: { status: string; errorCode: string }[];
    };
    assert.equal(detail1.items[0].status, 'failed');
    assert.equal(detail1.items[0].errorCode, 'VISION_NOT_SUPPORTED');

    // 7b. 开启 localOcrFallback 后重试失败项：自动走本机 OCR + 裁图并挂载配图，入库标为待核对
    await appOcr.inject({
      method: 'PATCH',
      url: `/api/bank/import-jobs/${scan1.job.id}`,
      payload: { config: { localOcrFallback: true, markSourceAnsweredReviewed: true } },
    });
    await appOcr.inject({
      method: 'POST',
      url: `/api/bank/import-jobs/${scan1.job.id}/retry-failed`,
      payload: { autoStart: true },
    });
    await mgrOcr.waitForIdle(scan1.job.id);
    assert.equal(sawOcrFlag, true, '本机 OCR 兜底应向文本模型传递 ocrFallback=true');
    const ocrQs = repo.listBank({ batchId: scan1.job.id, limit: 10 }).items;
    assert.equal(ocrQs.length, 1);
    assert.equal(ocrQs[0].reviewed, false, '本机 OCR 兜底题目必须标为待核对');
    assert.ok((ocrQs[0].question.figure as { image?: { assetId?: string } })?.image?.assetId, '本机 OCR 兜底应自动裁切并挂载题图');

    // 7c. 多模态 Vision 混合补图：模型标了 needsFigure=true 但未给 figureBox，自动由本机检测补图挂载
    const hybrid = await attachCroppedFiguresToItems({
      repo,
      imageBuf: TINY_PNG,
      fallbackName: 'exam.png',
      items: [
        {
          type: '单选',
          stem: '如下图，4 个圆形半径为 2 cm，求面积。',
          options: [],
          answer: 'C',
          answerFromSource: false,
          explanation: '略',
          knowledgePoints: ['圆的面积'],
          difficulty: '中等',
          grade: '六年级',
          needsFigure: true,
          figureBox: null,
          checks: [],
        },
      ],
      localAnalyzer: fakeLocalAnalyzer,
    });
    assert.equal(hybrid.figures.size, 1);
    assert.equal(hybrid.items[0].figureRef, 'fig_1');
    assert.equal(hybrid.items[0].needsFigure, false);

    await appOcr.close();
    ok('DeepSeek 纯文本拒图拦截、本机 OCR + 自动裁图兜底重试、以及 Vision 缺坐标混合补图验证通过');
  }

  // 8. 高 DPI（300 DPI）图片像素级裁切防纯白回归 + 空白 figureBox 自动回退 + 32 位全零 Alpha DIB 修复
  {
    // 8a. 32 位 Windows DIB（第 4 字节全 0）提取后应自动补全不透明 Alpha=0xFF
    const dibW = 10;
    const dibH = 10;
    const dib = new Uint8Array(40 + dibW * dibH * 4);
    const dv = new DataView(dib.buffer);
    dv.setUint32(0, 40, true);
    dv.setInt32(4, dibW, true);
    dv.setInt32(8, dibH, true);
    dv.setUint16(12, 1, true);
    dv.setUint16(14, 32, true);
    dv.setUint32(16, 0, true);
    // 像素全黑 BGR=0,0,0 且保留位=0x00
    const fakeEmf = new Uint8Array(Buffer.concat([Buffer.from([0x01, 0, 0, 0, ...new Array(36).fill(0), 0x20, 0x45, 0x4d, 0x46]), dib]));
    const extDib = extractEmbeddedRasterFromMetafile(fakeEmf);
    assert.ok(extDib && extDib.kind === 'bmp');
    assert.equal(extDib.buf[14 + 40 + 3], 0xff, '32 位全零 Alpha DIB 应自动修复为不透明 0xFF，避免转 PNG 后变纯白');

    if (process.platform === 'darwin') {
      const { execFileSync } = await import('node:child_process');
      const dpiImg = join(tmp, 'dpi300_regression.jpg');
      execFileSync('/usr/bin/osascript', [
        '-l',
        'JavaScript',
        '-e',
        `ObjC.import("AppKit");
         function run(argv) {
           var rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
             null, 800, 800, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0
           );
           rep.size = $.NSMakeSize(192, 192);
           $.NSGraphicsContext.saveGraphicsState;
           $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
           $.NSColor.whiteColor.setFill; $.NSRectFill($.NSMakeRect(0, 0, 192, 192));
           $.NSColor.blackColor.setFill; $.NSRectFill($.NSMakeRect(48, 48, 96, 96));
           $.NSGraphicsContext.restoreGraphicsState;
           rep.representationUsingTypeProperties($.NSBitmapImageFileTypeJPEG, $.NSDictionary.dictionary).writeToFileAtomically(argv[0], true);
           return "ok";
         }`,
        dpiImg,
      ]);
      const { readFileSync } = await import('node:fs');
      const dpiBuf = new Uint8Array(readFileSync(dpiImg));
      const cropped = await cropImageRegions(
        dpiBuf,
        [
          { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }, // 黑色图形区
          { x: 0.0, y: 0.0, w: 0.2, h: 0.2 }, // 纯白页边
        ],
        'dpi300_regression.jpg',
      );
      assert.ok(cropped[0] && cropped[0].inkRatio > 0.5, `300 DPI 图片裁切不应变纯白，实际 inkRatio=${cropped[0]?.inkRatio}`);
      assert.ok(cropped[1] && cropped[1].inkRatio < 0.01, `纯白页边应被准确识别为 inkRatio≈0，实际=${cropped[1]?.inkRatio}`);

      // 若 Vision 模型给出落到纯白页边的错误 figureBox，应自动放弃纯白裁图并走本机版面检测补图
      const recovered = await attachCroppedFiguresToItems({
        repo,
        imageBuf: dpiBuf,
        fallbackName: 'dpi300_regression.jpg',
        items: [
          {
            type: '解答',
            stem: '如图，求中间正方形面积。',
            options: [],
            answer: '略',
            answerFromSource: false,
            explanation: '略',
            knowledgePoints: ['正方形面积'],
            difficulty: '中等',
            grade: '八年级',
            needsFigure: true,
            figureBox: [0, 0, 180, 180], // 故意指到空白角落
            checks: [],
          },
        ],
        localAnalyzer: async () => ({
          width: 800,
          height: 800,
          splitX: null,
          lines: [],
          text: '',
          diagrams: [
            {
              refKey: 'fig_1',
              rect: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 },
              col: 0,
              labels: [],
              precedingText: '如图，求中间正方形面积',
              buf: cropped[0]!.buf,
              width: cropped[0]!.width,
              height: cropped[0]!.height,
            },
          ],
          avgConfidence: 1,
        }),
      });
      assert.equal(recovered.figures.size, 1);
      assert.equal(recovered.items[0].figureRef, 'fig_1');
      assert.equal(recovered.items[0].needsFigure, false);
    }
    ok('高 DPI（300 DPI）防纯白裁切、空白 figureBox 自动回退与 32 位 DIB Alpha 修复验证通过');
  }

  // 9. 安全边界：非本机 IP 请求 local_dir 扫描应被 403 拒绝，但允许 browser_upload
  {
    const appSec = Fastify();
    appSec.setErrorHandler((err, _req, reply) => {
      if (err instanceof ApiError) return reply.status(err.status).send(err.toBody());
      return reply.status(500).send({ error: { code: 'INTERNAL', message: String(err) } });
    });
    registerBankFolderImport(appSec, repo, { skipModelCheck: true });

    const denied = await appSec.inject({
      method: 'POST',
      url: '/api/bank/import-jobs/scan',
      remoteAddress: '192.168.1.50',
      payload: { mode: 'local_dir', rootPath: tmp },
    });
    assert.equal(denied.statusCode, 403, `非本机 local_dir 扫描应返回 403，实际=${denied.statusCode}`);

    const allowedUpload = await appSec.inject({
      method: 'POST',
      url: '/api/bank/import-jobs/scan',
      remoteAddress: '192.168.1.50',
      payload: {
        mode: 'browser_upload',
        folderName: '远程上传测试',
        files: [{ relPath: 'test.md', fileHash: 'abc123', fileSize: 12, mtimeMs: 1 }],
      },
    });
    assert.equal(allowedUpload.statusCode, 200, `远程 browser_upload 扫描应允许，实际=${allowedUpload.statusCode}`);
    await appSec.close();
    ok('非本机 local_dir 目录扫描 403 拦截与远程 browser_upload 放行验证通过');
  }

  db.close();
  console.log(`\n全部 ${n} 项题库文件夹批量导入与断点续读检查通过 ✔`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
