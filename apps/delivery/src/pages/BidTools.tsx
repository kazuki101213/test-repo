import { useRef } from 'react';
import BidCalculator from './BidCalculator';
import BidDaysOff from './BidDaysOff';

// 入札計算ツールの中の2つのタブ。一度開いた方は隠すだけにして、入力した数字や選んだ日を残す（開いていない方は読み込まない）。
export default function BidTools({ workDays, admin }: { workDays: boolean; admin: boolean }) {
  const opened = useRef({ calculator: false, workDays: false });
  opened.current[workDays ? 'workDays' : 'calculator'] = true;
  return <>
    {opened.current.calculator && <div className="bid-tools-page" hidden={workDays}><BidCalculator /></div>}
    {opened.current.workDays && <div className="bid-tools-page" hidden={!workDays}><BidDaysOff admin={admin} /></div>}
  </>;
}
