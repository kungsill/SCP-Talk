import 'package:client_core/client_core.dart';
import 'package:test/test.dart';

void main() {
  Message msg(Map<String, dynamic> extra) => Message.fromJson({'id': 'm', 'conversationId': 'c', 'seq': 1, 'type': 'text', 'createdAt': 0, ...extra});

  test('reactions come with a message and survive copying', () {
    final m = msg({
      'reactions': [
        {'emoji': '👍', 'userIds': ['a', 'me']},
        {'emoji': '❤️', 'userIds': ['b']},
      ],
    });
    expect(m.reactions.map((r) => '${r.emoji}${r.userIds.length}'), ['👍2', '❤️1']);
    expect(m.myReaction('me'), '👍');
    expect(m.myReaction('z'), isNull);
    expect(m.copyWith(state: SendState.sent).reactions.length, 2);
    expect(msg({}).reactions, isEmpty);
    expect(m.copyWith(recalled: true).reactions, isEmpty);
  });

  test('a sticker message names its picture; anything else is refused', () {
    final s = msg({'type': 'sticker', 'body': 'work/salute'});
    expect(s.isSticker, isTrue);
    expect(stickerPath('work/salute'), '/stickers/work/salute.webp');
    expect(stickerPath('noto/1f602', thumb: true), '/stickers/noto/1f602-t.webp');
    expect(stickerPath('../etc/passwd'), isNull);
    expect(stickerPath('https://x/y'), isNull);
  });

  test('the quick reactions match the server', () {
    expect(quickReactions, ['👍', '❤️', '😂', '😮', '😢', '🙏', '✅']);
  });

  test('a sticker catalog is read from the server file', () {
    final c = StickerCatalog.fromJson({
      'version': 1,
      'packs': [
        {'id': 'work', 'name': 'งาน รพ.', 'animated': false, 'credit': 'Fluent', 'stickers': [{'id': 'salute', 'label': 'รับทราบ', 'caption': 'รับทราบ'}]},
      ],
    });
    expect(c.packs.single.stickers.single.ref, 'work/salute');
    expect(c.find('work/salute')?.caption, 'รับทราบ');
    expect(c.find('work/none'), isNull);
  });
}
