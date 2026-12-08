// 知识卡 id 规则唯一来源：一条字幕（cue）最多一张卡，id = `${episode}-${cue}`。
// build-cards 生成、check-data 校验都用它；现有 164 张卡全部符合（同 cue 0 张重复）。
export const cardId = (episode, cue) => `${episode}-${cue}`;
