--
-- Restore-drill fixture: the shape of the nightly `pg_dump --no-owner --no-privileges --format=plain` (lib/backup/db.ts),
-- cut down to three tables of made-up rows. No real data. COPY rows exercise NULL, tab, newline, backslash, quote,
-- non-ASCII and JSON so the restore path is proven on the same encoding a real dump uses.
--

\restrict drillfixture0000000000000000000000000000000000000000000000

-- Dumped from database version 17.6
-- Dumped by pg_dump version 18.1

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: User; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."User" (
    id text NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    timezone text DEFAULT 'Asia/Kolkata'::text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: Post; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Post" (
    id text NOT NULL,
    "userId" text NOT NULL,
    title text,
    story text,
    status text DEFAULT 'draft'::text NOT NULL,
    "requireApproval" boolean DEFAULT false NOT NULL,
    "scheduledAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);


--
-- Name: Setting; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."Setting" (
    key text NOT NULL,
    value text NOT NULL
);


--
-- Data for Name: Post; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public."Post" (id, "userId", title, story, status, "requireApproval", "scheduledAt", "createdAt") FROM stdin;
post_fx_1	user_fx_1	Morning routine	\N	published	f	\N	2026-12-01 03:15:00.000
post_fx_2	user_fx_1	Tab\there	line one\nline two	scheduled	t	2026-12-20 12:30:00.000	2026-12-05 09:00:00.000
post_fx_3	user_fx_2	Back\\slash and it's quoted	{"mode":"own","seen":true}	draft	f	\N	2026-12-08 18:45:10.250
post_fx_4	user_fx_3	Café ☕ नमस्ते	\N	failed	f	\N	2026-12-11 21:00:00.000
\.


--
-- Data for Name: Setting; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public."Setting" (key, value) FROM stdin;
backup:db:last	1796160600000
backup:db:lastKey	backups/db/outly-2026-12-01.sql.gz
backup:db:lastBytes	612345
\.


--
-- Data for Name: User; Type: TABLE DATA; Schema: public; Owner: -
--

COPY public."User" (id, name, email, timezone, "createdAt") FROM stdin;
user_fx_1	Drill Creator	creator@drill.invalid	Asia/Kolkata	2026-11-20 10:00:00.000
user_fx_2	Drill Editor	editor@drill.invalid	Europe/London	2026-11-28 14:20:00.000
user_fx_3	Drill Viewer	viewer@drill.invalid	Asia/Kolkata	2026-12-10 07:05:00.000
\.


--
-- Name: Post Post_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Post"
    ADD CONSTRAINT "Post_pkey" PRIMARY KEY (id);


--
-- Name: Setting Setting_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Setting"
    ADD CONSTRAINT "Setting_pkey" PRIMARY KEY (key);


--
-- Name: User User_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."User"
    ADD CONSTRAINT "User_pkey" PRIMARY KEY (id);


--
-- Name: User_email_key; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "User_email_key" ON public."User" USING btree (email);


--
-- Name: Post Post_userId_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."Post"
    ADD CONSTRAINT "Post_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--

\unrestrict drillfixture0000000000000000000000000000000000000000000000

