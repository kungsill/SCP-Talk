import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:provider/provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'services/notifier.dart';
import 'state/app_state.dart';
import 'ui/home_page.dart';
import 'ui/login_page.dart';
import 'ui/onboarding_page.dart';
import 'ui/forced_password_page.dart';
import 'ui/theme.dart';
import 'ui/security_page.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final app = await bootstrap();
  runApp(ScpTalkApp(state: app));
}

/// Creates and initialises the application state (also used by integration tests).
Future<AppState> bootstrap() async {
  await initializeDateFormatting('th');
  final prefs = await SharedPreferences.getInstance();
  final notifier = Notifier();
  await notifier.init();
  final state = AppState(prefs: prefs, notifier: notifier);
  await state.init();
  return state;
}

class ScpTalkApp extends StatefulWidget {
  final AppState state;
  const ScpTalkApp({super.key, required this.state});

  @override
  State<ScpTalkApp> createState() => _ScpTalkAppState();
}

class _ScpTalkAppState extends State<ScpTalkApp> with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    widget.state.setForeground(s == AppLifecycleState.resumed);
  }

  @override
  Widget build(BuildContext context) {
    return ChangeNotifierProvider.value(
      value: widget.state,
      child: MaterialApp(
        title: 'SCP Talk',
        debugShowCheckedModeBanner: false,
        theme: buildTheme(Brightness.light),
        darkTheme: buildTheme(Brightness.dark),
        locale: const Locale('th'),
        supportedLocales: const [Locale('th'), Locale('en')],
        localizationsDelegates: const [GlobalMaterialLocalizations.delegate, GlobalWidgetsLocalizations.delegate, GlobalCupertinoLocalizations.delegate],
        home: const _Root(),
      ),
    );
  }
}

class _Root extends StatelessWidget {
  const _Root();

  @override
  Widget build(BuildContext context) {
    final status = context.select<AppState, AppStatus>((s) => s.status);
    return switch (status) {
      AppStatus.starting => const Scaffold(body: Center(child: CircularProgressIndicator())),
      AppStatus.loggedOut => const LoginPage(),
      AppStatus.locked => const DeviceUnlockPage(),
      AppStatus.mustChangePassword => const ForcedPasswordPage(),
      AppStatus.noOrg => const OnboardingPage(),
      AppStatus.ready => const HomePage(),
    };
  }
}
