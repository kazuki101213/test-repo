// 画面の試験用：pollWhileInUse を、その試験の偽のタイマーにつなぐ（操作の有無による休みは verify-poll-while-in-use.cjs で確かめる）。
module.exports = timers => ({ pollWhileInUse: (read, ms) => { const id = timers().setInterval(read, ms); return () => timers().clearInterval(id); } });
