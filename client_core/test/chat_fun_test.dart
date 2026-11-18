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

  test("the organization's own stickers load signed in through the API", () {
    expect(stickerPath('org/11111111-1111-1111-1111-111111111111'), isNull);
    expect(orgStickerId('org/11111111-1111-1111-1111-111111111111'), '11111111-1111-1111-1111-111111111111');
    expect(orgStickerId('noto/1f602'), isNull);
    final c = StickerCatalog.fromJson({'packs': [{'id': 'noto', 'name': 'ขยับได้', 'stickers': [{'id': '1f602', 'label': 'ขำ'}]}]}).withOrg([
      OrgSticker.fromJson({'id': 'a1', 'pack': 'มาสคอต', 'label': 'สู้ๆ'}),
      OrgSticker.fromJson({'id': 'a2', 'pack': 'มาสคอต', 'label': ''}),
      OrgSticker.fromJson({'id': 'b1', 'pack': 'ปีใหม่', 'label': 'สวัสดีปีใหม่'}),
    ]);
    expect(c.packs.map((p) => p.name), ['มาสคอต', 'ปีใหม่', 'ขยับได้']);
    expect(c.packs.first.stickers.map((s) => s.ref), ['org/a1', 'org/a2']);
    expect(c.find('org/b1')?.label, 'สวัสดีปีใหม่');
  });

  test('a GIF search page reads results and the next offset', () {
    final page = GifPage.fromJson({'gifs': [{'id': 'Abc123', 'title': 'happy cat', 'width': 200, 'height': 150}], 'next': 24});
    expect(page.gifs.single.id, 'Abc123');
    expect(page.gifs.single.aspect, closeTo(200 / 150, 0.001));
    expect(page.next, 24);
    expect(GifPage.fromJson({'gifs': [], 'next': null}).next, isNull);
  });
}
