// 그라운드 금고 폴더 위치 — 결정 장부·사람 원문 기록이 같이 쓴다(순환 import 없이).
import { join } from 'node:path';
import { paths } from '../workspace.mjs';

export const groundDir = (wsId) => join(paths(wsId).root, 'ground');
