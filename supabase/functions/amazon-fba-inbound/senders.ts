// 3アプリ化 第5段階：FBA納品の発送元はアプリごとの設定（AMAZON_FBA_SENDERS）から。設定が無いアプリは今までの値（workflow.ts の senders）。
// workflow.ts は画面側も読むので、Deno の環境変数を読むこの部分は分けてある。
import {fbaSenders,type FbaSender} from '../_shared/amazonTenant.ts';
import {senders as defaults,WorkflowError,type Account} from './workflow.ts';

const configured=fbaSenders({'amazon-1':defaults.FBA1,'amazon-2':defaults.FBA2});
export const accountSenders:Record<Account,FbaSender|null>={FBA1:configured['amazon-1'],FBA2:configured['amazon-2']};
export function senderFor(account:Account):FbaSender {
 const sender=accountSenders[account];
 if(!sender) throw new WorkflowError(503,`${account}の発送元が設定されていません。`);
 return sender;
}
