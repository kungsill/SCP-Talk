// วาง web/src/app/api/scp-assistant/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { handleScpBridge } from '@/server/scp-assistant-bridge';
import {ApiError} from '@/lib/errors';
export const runtime='nodejs';
export async function POST(req:NextRequest){
 if(Number(req.headers.get('content-length')||0)>16384)return NextResponse.json({error:'request too large'},{status:413});
 const raw=await req.text();if(Buffer.byteLength(raw)>16384)return NextResponse.json({error:'request too large'},{status:413});
 try{return NextResponse.json(await handleScpBridge(raw,req.headers))}catch(error){if(error instanceof ApiError&&[400,404,409].includes(error.status))return NextResponse.json({error:{message:error.message.slice(0,300)}},{status:error.status});return NextResponse.json({error:'bridge request rejected'},{status:403})}
}
