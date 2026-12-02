-- น้องชมพู's main brain becomes the router service (scp-talk-ai: KKU Cloud
-- models with fallback, Typhoon in its own Ollama, SearXNG web search, and
-- memory per chat). The direct Typhoon/KKU rows stay, behind it, as fallback
-- when the router does not answer. Policy is unchanged: the "external" row
-- only receives public data, and restricted data is never sent anywhere.

UPDATE ai_providers SET priority = priority + 2 WHERE kind <> 'router';

INSERT INTO ai_providers (id,org_id,kind,name,base_url,model,key_env,max_level,roles,priority,daily_token_limit,enabled,note,created_at,updated_at)
SELECT 'router-cloud-' || org_id, org_id, 'router', 'น้องชมพู Router · KKU Cloud + ค้นหาเว็บ', 'http://127.0.0.1:8010', 'external', '',
       'public', 'general,analysis,it', 0, 0, TRUE,
       'สมองหลัก: KKU Cloud หลายโมเดลสลับอัตโนมัติ + ค้นหาเว็บ (SearXNG) จำบทสนทนาต่อเนื่อง รับเฉพาะข้อมูลเผยแพร่ (Public)',
       created_at, created_at
FROM ai_assistants;

INSERT INTO ai_providers (id,org_id,kind,name,base_url,model,key_env,max_level,roles,priority,daily_token_limit,enabled,note,created_at,updated_at)
SELECT 'router-local-' || org_id, org_id, 'router', 'น้องชมพู Router · ในเครื่อง (Typhoon)', 'http://127.0.0.1:8010', 'local', '',
       'internal', 'general,it,analysis,medical', 1, 0, TRUE,
       'สมองหลักในเครื่อง: Typhoon ใน router จำบทสนทนาต่อเนื่อง ข้อมูลภายในไม่ออกไปภายนอก',
       created_at, created_at
FROM ai_assistants;
