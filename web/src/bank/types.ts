import type { Difficulty, Question, QuestionFigure, QuestionOption, QuestionType, VisionCapability } from '../ai/types';
import type { SubjectId } from '../subjects/subjects';

export type BankGenMode = 'variant' | 'synthesis' | 'style';
export type BankOrigin = 'own' | 'ai';

export interface BankSourceMeta {
  boardId?: string;
  boardTitle?: string;
  cardId?: string;
  origin?: 'board' | 'manual' | 'import' | 'seed' | 'image' | 'folder';
  batchId?: string;
  relPath?: string;
  fileHash?: string;
  chunkIndex?: number;
  answerFromSource?: boolean;
}

export interface BankQuestion {
  id: string;
  origin: BankOrigin;
  subject: SubjectId;
  grade: string;
  type: QuestionType;
  difficulty: Difficulty;
  reviewed: boolean;
  tags: string[];
  source: BankSourceMeta;
  question: Question;
  usageCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface BankFilter {
  origin?: BankOrigin | '';
  subject?: SubjectId | '';
  grade?: string;
  type?: QuestionType | '';
  difficulty?: Difficulty | '';
  kp?: string;
  tag?: string;
  batchId?: string;
  reviewedOnly?: boolean;
  unreviewedOnly?: boolean;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface BankListResult {
  items: BankQuestion[];
  total: number;
  tags: string[];
  knowledgePoints: string[];
  grades?: string[];
}

export interface BankPickResult {
  picked: BankQuestion[];
  missingTypes: QuestionType[];
  referenceIds: string[];
}

export interface BankExportBundle {
  schema: 1;
  exportedAt: number;
  items: BankQuestion[];
}

export interface BankExtractedItem {
  type: QuestionType;
  stem: string;
  options: QuestionOption[];
  answer: string;
  answerFromImage: boolean;
  explanation: string;
  knowledgePoints: string[];
  difficulty: Difficulty;
  grade: string;
  needsFigure: boolean;
  figure?: QuestionFigure;
  checks: Question['checks'];
}

export interface BankExtractResult {
  items: BankExtractedItem[];
  personalInfoSuspected: boolean;
  personalInfoNote: string;
  usedLocalOcr?: boolean;
}

export type BankImportSourceMode = 'local_dir' | 'browser_upload';
export type BankImportJobStatus = 'scanning' | 'ready' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
export type BankImportFileType = 'markdown' | 'text' | 'json' | 'image' | 'docx' | 'pdf';
export type BankImportItemStatus = 'pending' | 'processing' | 'done' | 'failed' | 'skipped';

export interface BankImportConfig {
  subject: SubjectId;
  grade: string;
  difficulty: Difficulty;
  autoTagFromPath: boolean;
  autoInferMetaFromPath: boolean;
  preserveOriginalAnswer: boolean;
  markSourceAnsweredReviewed: boolean;
  deduplicate: boolean;
  overwriteDuplicate: boolean;
  pdfVisionMode: boolean;
  localOcrFallback?: boolean;
  jsonAiEnrich: boolean;
  concurrency: number;
  batchTag: string;
}

export interface BankImportStats {
  totalFiles: number;
  selectedFiles: number;
  doneFiles: number;
  skippedFiles: number;
  failedFiles: number;
  pendingFiles: number;
  processingFiles: number;
  totalChunks: number;
  doneChunks: number;
  extractedQuestions: number;
  importedQuestions: number;
  duplicateQuestions: number;
  needsFigureQuestions: number;
  unreviewedQuestions: number;
}

export interface BankImportInferredMeta {
  subject?: string;
  grade?: string;
  tags: string[];
  alreadyImported?: boolean;
}

export interface BankImportJob {
  id: string;
  sourceMode: BankImportSourceMode;
  rootPath: string;
  folderName: string;
  folderFingerprint: string;
  status: BankImportJobStatus;
  config: BankImportConfig;
  stats: BankImportStats;
  lastError: string;
  createdAt: number;
  updatedAt: number;
}

export interface BankImportItem {
  id: string;
  jobId: string;
  relPath: string;
  fileHash: string;
  fileType: BankImportFileType;
  fileSize: number;
  mtimeMs: number;
  selected: boolean;
  status: BankImportItemStatus;
  chunkTotal: number;
  chunkDone: number;
  inferredMeta: BankImportInferredMeta;
  extractedCount: number;
  importedCount: number;
  duplicateCount: number;
  errorCode: string;
  errorMessage: string;
  retryCount: number;
  updatedAt: number;
}

export interface BankImportScanResult {
  job: BankImportJob;
  items: BankImportItem[];
  visionCapability?: VisionCapability;
  scanMeta: {
    ignoredCount: number;
    embeddedImageCount: number;
    truncated: boolean;
    previouslyImportedCount: number;
  };
}
