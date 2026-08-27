import { expect, it } from 'vitest';
import { FormDefinitionSchema } from '@chiyu/contracts';

it('rejects B-layer fields exposed to LLM', () => {
  const result=FormDefinitionSchema.safeParse({schemaId:'case.private',version:1,title:'민감자료',status:'draft',fields:[{fieldKey:'identity.rrn',label:'주민등록번호',type:'short_text',requiredAt:'never',sensitivityTier:'B1',llmAllowed:true,retentionPolicy:'purpose_end'}]});
  expect(result.success).toBe(false);
});
it('rejects duplicate field keys', () => {
  const field={fieldKey:'case.memo',label:'메모',type:'long_text',requiredAt:'never',sensitivityTier:'A',llmAllowed:false,retentionPolicy:'case_plus_3y'};
  expect(FormDefinitionSchema.safeParse({schemaId:'case.note',version:1,title:'사건 메모',status:'draft',fields:[field,field]}).success).toBe(false);
});

