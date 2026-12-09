// 도움말 주제 목록 — src/help/index.mjs가 검색한다. 주제 하나 = 파일 하나(src/help/topics/<id>.mjs).
// 레일 화면·설정 탭마다 주제가 있어야 한다 — test/help-coverage.test.mjs가 검사한다.
import navigation from './topics/navigation.mjs';
import deck from './topics/deck.mjs';
import usage from './topics/usage.mjs';
import todos from './topics/todos.mjs';
import deckSide from './topics/deck-side.mjs';
import sidebar from './topics/sidebar.mjs';
import agentMenu from './topics/agent-menu.mjs';
import status from './topics/status.mjs';
import agentSettings from './topics/agent-settings.mjs';
import agents from './topics/agents.mjs';
import chat from './topics/chat.mjs';
import room from './topics/room.mjs';
import compete from './topics/compete.mjs';
import mail from './topics/mail.mjs';
import email from './topics/email.mjs';
import calendar from './topics/calendar.mjs';
import artifacts from './topics/artifacts.mjs';
import activity from './topics/activity.mjs';
import memory from './topics/memory.mjs';
import routines from './topics/routines.mjs';
import approvals from './topics/approvals.mjs';
import market from './topics/market.mjs';
import connectors from './topics/connectors.mjs';
import secrets from './topics/secrets.mjs';
import trash from './topics/trash.mjs';
import runners from './topics/runners.mjs';
import settings from './topics/settings.mjs';
import sync from './topics/sync.mjs';
import messenger from './topics/messenger.mjs';
import plan from './topics/plan.mjs';
import agentPosts from './topics/agent-posts.mjs';
import trace from './topics/trace.mjs';
import split from './topics/split.mjs';
import home from './topics/home.mjs';
import feedback from './topics/feedback.mjs';
import chatCards from './topics/chat-cards.mjs';
import heartbeatGoal from './topics/heartbeat-goal.mjs';

export const TOPICS = Object.freeze([
  navigation, deck, usage, todos, deckSide, agents, chat, room, compete, mail, email, calendar, artifacts, activity, memory,
  routines, heartbeatGoal, approvals, status, market, connectors, secrets, trash, runners, settings, sync, messenger, plan,
  agentSettings, agentPosts, trace, split, home, feedback, chatCards, sidebar, agentMenu,
]);
