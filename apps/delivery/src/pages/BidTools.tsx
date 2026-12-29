import { useRef } from 'react';
import BidCalculator from './BidCalculator';
import BidDaysOff from './BidDaysOff';

// 入札計算ツールの中の2つのタブ。一度開いた方は隠すだけにして、入力した数字や選んだ日を残す（開いていない方は読み込まない）。
export default function BidTools({ daysOff }: { daysOff: boolean }) {
  const opened = useRef({ calculator: false, daysOff: false });
  opened.current[daysOff ? 'daysOff' : 'calculator'] = true;
  return <>
    {opened.current.calculator && <div className="bid-tools-page" hidden={daysOff}><BidCalculator /></div>}
    {opened.current.daysOff && <div className="bid-tools-page" hidden={!daysOff}><BidDaysOff /></div>}
  </>;
}
