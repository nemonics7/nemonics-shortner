// Cloudflare Worker for Link Shortener
import { createClient } from '@supabase/supabase-js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);

    // Short link redirect
    if (request.method === 'GET' && path !== '/' && !path.startsWith('/api') && !path.startsWith('/dashboard') && path.split('/').length === 2) {
      const shortCode = path.slice(1);
      
      const { data: link, error } = await supabase
        .from('links')
        .select('id, original_url')
        .eq('short_code', shortCode)
        .single();

      if (error || !link) {
        return new Response('Link not found', { status: 404 });
      }

      const ip = request.headers.get('cf-connecting-ip') || 'unknown';
      const ua = request.headers.get('user-agent') || 'unknown';
      const visitorHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip + ua))
        .then(buf => Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join(''));

      await supabase.rpc('increment_link_clicks', {
        p_short_code: shortCode,
        p_visitor_hash: visitorHash
      });

      return Response.redirect(link.original_url, 302);
    }

    // API Routes
    if (path.startsWith('/api')) {
      const authHeader = request.headers.get('Authorization');
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      const token = authHeader.split(' ')[1];
      const { data: { user }, error: authError } = await supabase.auth.getUser(token);

      if (authError || !user) {
        return new Response(JSON.stringify({ error: 'Invalid token' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      // Create short link
      if (path === '/api/links' && request.method === 'POST') {
        const body = await request.json();
        const { original_url, short_code } = body;

        if (!original_url) {
          return new Response(JSON.stringify({ error: 'original_url required' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }

        let code = short_code;
        if (!code) {
          code = Math.random().toString(36).substring(2, 8);
          let attempts = 0;
          while (attempts < 5) {
            const { data: exists } = await supabase.from('links').select('id').eq('short_code', code).single();
            if (!exists) break;
            code = Math.random().toString(36).substring(2, 8);
            attempts++;
          }
        }

        const { data, error } = await supabase
          .from('links')
          .insert({
            user_id: user.id,
            short_code: code,
            original_url: original_url
          })
          .select()
          .single();

        if (error) {
          return new Response(JSON.stringify({ error: error.message }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }

        return new Response(JSON.stringify({ success: true, link: data, short_url: `${url.origin}/${code}` }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      // Get user's links
      if (path === '/api/links' && request.method === 'GET') {
        const { data, error } = await supabase
          .from('links')
          .select('*')
          .eq('user_id', user.id)
          .order('created_at', { ascending: false });

        if (error) {
          return new Response(JSON.stringify({ error: error.message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }

        return new Response(JSON.stringify(data), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      // Admin: Create user
      if (path === '/api/admin/create-user' && request.method === 'POST') {
        const body = await request.json();
        const { email, password } = body;

        const { data, error } = await supabase.auth.admin.createUser({
          email,
          password,
          email_confirm: true
        });

        if (error) {
          return new Response(JSON.stringify({ error: error.message }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }

        return new Response(JSON.stringify({ success: true, user: data.user }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    if (path === '/' || path === '/dashboard') {
      return new Response('Link Shortener API - Use dashboard frontend', { status: 200 });
    }

    return new Response('Not found', { status: 404 });
  }
};
