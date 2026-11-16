import 'package:client_core/client_core.dart';
import 'package:test/test.dart';

void main() {
  test('a user still on the temporary staff password is flagged and the flag survives saving', () {
    final u = User.fromJson({'id': 'u', 'email': '', 'displayName': 'นางสมศรี ใจดี', 'mustChangePassword': true});
    expect(u.mustChangePassword, isTrue);
    expect(User.fromJson(u.toJson()).mustChangePassword, isTrue);
    expect(User.fromJson({'id': 'v', 'email': 'a@b', 'displayName': 'A'}).mustChangePassword, isFalse);
  });
}
