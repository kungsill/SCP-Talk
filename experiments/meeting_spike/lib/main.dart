import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart' hide ConnectionState;
import 'package:livekit_client/livekit_client.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart' as rtc;

void main() => runApp(const MaterialApp(home: MeetingLab()));

class MeetingLab extends StatefulWidget {
  const MeetingLab({super.key});
  @override
  State<MeetingLab> createState() => _MeetingLabState();
}

class _MeetingLabState extends State<MeetingLab> {
  final room = Room();
  final http = HttpClient();
  final events = <String>[];
  late final listener = room.createListener();
  Timer? timer;
  int received = 0;
  String get identity => Platform.isAndroid ? 'android' : 'windows';
  bool busy = false;
  bool mic = false;
  bool camera = false;

  @override
  void initState() {
    super.initState();
    room.addListener(refresh);
    listener.on<DataReceivedEvent>((event) {
      received++;
      report('data_received');
      refresh();
    });
    listener.on<RoomDisconnectedEvent>((event) => report('disconnected'));
    WidgetsBinding.instance.addPostFrameCallback((_) => join());
  }

  void refresh() {
    if (mounted) setState(() {});
  }

  Future<void> report(
    String event, {
    Map<String, num> metrics = const {},
  }) async {
    if (mounted) {
      setState(() {
        events.insert(0, event);
        if (events.length > 12) events.removeLast();
      });
    }
    try {
      final request = await http.postUrl(
        Uri.parse('http://127.0.0.1:18781/telemetry'),
      );
      request.headers.contentType = ContentType.json;
      final body = utf8.encode(
        jsonEncode({
          'identity': identity,
          'event': event,
          'peers': room.remoteParticipants.length,
          'received': received,
          ...metrics,
        }),
      );
      request.contentLength = body.length;
      request.add(body);
      await (await request.close()).drain<void>();
    } catch (_) {
      /* The local broker may have stopped. */
    }
  }

  Future<void> join() async {
    if (busy || room.connectionState == ConnectionState.connected) return;
    setState(() => busy = true);
    try {
      final request = await http.getUrl(
        Uri.parse('http://127.0.0.1:18781/join?identity=$identity'),
      );
      final response = await request.close();
      if (response.statusCode != 200) {
        throw StateError('Join service ${response.statusCode}');
      }
      final data =
          jsonDecode(await utf8.decoder.bind(response).join())
              as Map<String, dynamic>;
      await room.connect(data['url'] as String, data['token'] as String);
      await report('connected');
      timer?.cancel();
      timer = Timer.periodic(const Duration(seconds: 3), (_) async {
        try {
          await room.localParticipant?.publishData(
            utf8.encode('ping:$identity'),
            reliable: true,
          );
        } catch (_) {
          await report('send_failed');
        }
        for (final participant in room.remoteParticipants.values) {
          for (final publication in participant.videoTrackPublications) {
            final track = publication.track;
            if (track is RemoteVideoTrack) {
              try {
                final stats = await track.getReceiverStats();
                if (stats != null) {
                  await report(
                    'video_stats',
                    metrics: {
                      'frames': stats.framesDecoded ?? 0,
                      'bytes': stats.bytesReceived ?? 0,
                    },
                  );
                }
              } catch (_) {
                await report('stats_unavailable');
              }
            }
          }
        }
      });
    } catch (error) {
      await report('join_failed:${error.runtimeType}');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> media(bool audio) async {
    try {
      if (audio) {
        await room.localParticipant?.setMicrophoneEnabled(!mic);
        setState(() => mic = !mic);
      } else {
        await room.localParticipant?.setCameraEnabled(!camera);
        setState(() => camera = !camera);
      }
      await report(audio ? 'microphone_toggled' : 'camera_toggled');
    } catch (error) {
      await report('media_failed:${error.runtimeType}');
    }
  }

  Future<void> sources() async {
    try {
      final sources = await rtc.desktopCapturer.getSources(
        types: [rtc.SourceType.Screen, rtc.SourceType.Window],
      );
      await report('screen_sources', metrics: {'sources': sources.length});
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Available sources (preview only)'),
          content: SizedBox(
            width: 420,
            child: ListView(
              shrinkWrap: true,
              children: sources
                  .map((s) => ListTile(title: Text(s.name)))
                  .toList(),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('Close'),
            ),
          ],
        ),
      );
    } catch (error) {
      await report('sources_failed:${error.runtimeType}');
    }
  }

  @override
  void dispose() {
    timer?.cancel();
    room.removeListener(refresh);
    listener.dispose();
    room.dispose();
    http.close(force: true);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tracks = room.remoteParticipants.values
        .expand((p) => p.videoTrackPublications)
        .map((p) => p.track)
        .whereType<VideoTrack>()
        .toList();
    final connected = room.connectionState == ConnectionState.connected;
    return Scaffold(
      appBar: AppBar(title: const Text('SCP Meeting Lab — Phase 0')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          const Text('Isolated test room • not connected to SCP Talk accounts'),
          const SizedBox(height: 16),
          Text(
            '$identity | ${room.connectionState.name}',
            style: Theme.of(context).textTheme.headlineSmall,
          ),
          Text(
            'Remote participants: ${room.remoteParticipants.length} • Data packets received: $received',
          ),
          const SizedBox(height: 16),
          Wrap(
            spacing: 12,
            runSpacing: 12,
            children: [
              FilledButton(
                onPressed: busy || connected ? null : join,
                child: const Text('Join / Retry'),
              ),
              OutlinedButton(
                onPressed: connected ? () => media(true) : null,
                child: Text(mic ? 'Mute microphone' : 'Enable microphone'),
              ),
              OutlinedButton(
                onPressed: connected ? () => media(false) : null,
                child: Text(camera ? 'Disable camera' : 'Enable camera'),
              ),
              OutlinedButton(
                onPressed: () async {
                  timer?.cancel();
                  await room.disconnect();
                },
                child: const Text('Leave'),
              ),
              if (Platform.isWindows)
                OutlinedButton(
                  onPressed: sources,
                  child: const Text('List share sources'),
                ),
            ],
          ),
          const SizedBox(height: 16),
          const Text(
            'Microphone and camera start OFF. Enable manually to test hardware. Emulator data-channel success does not verify audio/video quality.',
          ),
          for (final track in tracks)
            SizedBox(height: 280, child: VideoTrackRenderer(track)),
          const Divider(),
          ...events.map((e) => Text(e)),
        ],
      ),
    );
  }
}
