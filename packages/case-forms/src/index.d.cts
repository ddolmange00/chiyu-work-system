// 사건 양식의 형태. 로우데이터 시트 한 장이 스키마 하나에 대응한다.
export type CaseFormField = {
  fieldKey: string;
  label: string;
  type: string;
  group?: string;
  requiredAt?: string;
  sensitivityTier?: 'A' | 'B1' | 'B2' | 'C';
  llmAllowed?: boolean;
  retentionPolicy?: string;
  analysisAllowed?: boolean;
  legalTags?: string[];
  options?: string[];
  placeholder?: string;
  /** 엑셀 삽입·추출에서 맞출 열 이름. 사람이 만든 표라 시트마다 표기가 흔들린다. */
  sourceHeader?: string;
};

export type CaseForm = {
  schemaId: string;
  title: string;
  diseaseId: string;
  /** 노무사님 로우데이터의 시트 이름. 엑셀 왕복이 이 값을 기준으로 맞춰진다. */
  sourceSheet: string;
  version: number;
  status: string;
  templateKind: string;
  fields: CaseFormField[];
};

export function buildDefaultForms(): CaseForm[];
