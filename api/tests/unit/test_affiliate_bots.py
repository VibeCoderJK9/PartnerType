"""Which visits count as a click: the User-Agent rule, no database."""
import pytest

from api import affiliate
from api.tests.integration.affiliate_helpers import BROWSER_UA

HEAD_AND_MISSING_CASES = [
    ("HEAD", BROWSER_UA),
    ("head", BROWSER_UA),
    ("GET", ""),
    ("GET", "   "),
    ("GET", "\t\n"),
    ("GET", None),
    ("GET", 42),
]

BOT_TOKEN_USER_AGENTS = [
    "Googlebot/2.1 (+http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "Twitterbot/1.0",
    "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
    "Discordbot/2.0",
    "TelegramBot (like TwitterBot)",
    "LinkedInBot/1.0",
    "GPTBot/1.0",
    "ClaudeBot/1.0",
    "AhrefsBot/7.0",
    "Applebot/0.1",
    "Mozilla/5.0 (compatible; ArchiveBot; +https://example.invalid/bot)",
    "SimplePreviewBot",
    "Pinterest/0.2 (+https://www.pinterest.com/bot.html)",
]

SUBSTRING_SAMPLES = {
    "crawler": "Mozilla/5.0 (compatible; ExampleCrawler/1.0; +https://example.invalid)",
    "spider": "Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)",
    "slurp": "Mozilla/5.0 (compatible; Yahoo! Slurp; http://help.yahoo.com/help/us/ysearch/slurp)",
    "slackbot": "Slackbot 1.0 (+https://api.slack.com/robots)",
    "facebookexternalhit": "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    "facebot": "Facebot/1.0",
    "whatsapp/": "WhatsApp/2.23.20.0 A",
    "skypeuripreview": "Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5",
    "bingpreview": "Mozilla/5.0 (Windows NT 6.1; WOW64) AppleWebKit/534+ (KHTML, like Gecko) BingPreview/1.0b",
    "web preview": "Mozilla/5.0 (compatible; Web Preview; +https://example.invalid)",
    "link preview": "Mozilla/5.0 (compatible; Chat Link Preview 1.0)",
    "embedly": "Mozilla/5.0 (compatible; Embedly/0.2; +http://support.embed.ly/)",
    "iframely": "Iframely/1.3.1 (+https://iframely.com/docs/about)",
    "vkshare": "Mozilla/5.0 (compatible; vkShare; +http://vk.com/dev/Share)",
    "outbrain": "Mozilla/5.0 (Java) outbrain",
    "quora link preview": "Quora Link Preview/1.0",
    "chatgpt-user": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0",
    "mediapartners-google": "Mediapartners-Google",
    "google-inspectiontool": "Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)",
    "lighthouse": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Safari/537.36 Chrome-Lighthouse"
    ),
    "headlesschrome": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
        "HeadlessChrome/131.0.0.0 Safari/537.36"
    ),
    "phantomjs": (
        "Mozilla/5.0 (Unknown; Linux x86_64) AppleWebKit/538.1 (KHTML, like Gecko) "
        "PhantomJS/2.1.1 Safari/538.1"
    ),
    "python-requests": "python-requests/2.32.3",
    "python-urllib": "Python-urllib/3.12",
    "aiohttp": "Python/3.12 aiohttp/3.10.5",
    "httpx": "python-httpx/0.27.2",
    "curl/": "curl/8.7.1",
    "wget/": "Wget/1.21.4 (linux-gnu)",
    "go-http-client": "Go-http-client/2.0",
    "java/": "Java/21.0.4",
    "apache-httpclient": "Apache-HttpClient/5.3.1 (Java/21.0.4)",
    "libwww-perl": "libwww-perl/6.77",
    "node-fetch": "node-fetch/3.3.2 (+https://github.com/node-fetch/node-fetch)",
    "axios/": "axios/1.7.7",
    "postmanruntime": "PostmanRuntime/7.42.0",
    "uptimerobot": "Mozilla/5.0+(compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)",
    "pingdom": "Mozilla/5.0 (X11; Linux x86_64) PingdomTMS/1.0",
    "statuscake": (
        "Mozilla/5.0 (Windows NT 6.2; WOW64) AppleWebKit/537.4 "
        "(KHTML, like Gecko) Safari/98723.24.2 (StatusCake)"
    ),
    "site24x7": "Site24x7",
    "ahrefs": "Mozilla/5.0 (compatible; AhrefsSiteAudit/6.1; +http://ahrefs.com/robot/site-audit)",
    "semrush": "Mozilla/5.0 (compatible; SemrushSiteAudit/2.0; +http://www.semrush.com/)",
    "mj12": "Mozilla/5.0 (compatible; MJ12/1.4.8)",
    "dotbot": "Mozilla/5.0 (compatible; DotBot/1.2; +https://opensiteexplorer.org/dotbot)",
    "petalbot": (
        "Mozilla/5.0 (Linux; Android 7.0;) AppleWebKit/537.36 (KHTML, like Gecko) "
        "Mobile Safari/537.36 (compatible; PetalBot)"
    ),
    "bytespider": (
        "Mozilla/5.0 (Linux; Android 5.0) AppleWebKit/537.36 (KHTML, like Gecko) "
        "Mobile Safari/537.36 (compatible; Bytespider)"
    ),
    "perplexity": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0)",
}

REAL_BROWSER_USER_AGENTS = [
    BROWSER_UA,
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0",
    (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"
    ),
    (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 "
        "(KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1"
    ),
    (
        "Mozilla/5.0 (Linux; Android 13; SM-S901B) AppleWebKit/537.36 (KHTML, like Gecko) "
        "SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36"
    ),
    (
        "Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230901.001; wv) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/117.0.0.0 Mobile Safari/537.36 "
        "Instagram 302.0.0.23.114 Android (33/13; 420dpi; 1080x2400; Google; Pixel 7)"
    ),
    (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 "
        "(KHTML, like Gecko) Mobile/21B74 [FBAN/FBIOS;FBAV/440.0.0.48.108;FBSV/17.1;FBSS/3]"
    ),
    (
        "Mozilla/5.0 (Linux; Android 13; SM-G991B Build/TP1A.220624.014; wv) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/118.0.0.0 "
        "Mobile Safari/537.36 [Pinterest/Android]"
    ),
    (
        "Mozilla/5.0 (Linux; Android 10; CUBOT X30) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/114.0.0.0 Mobile Safari/537.36"
    ),
    (
        "Mozilla/5.0 (Linux; Android 12; CUBOT_NOTE_20) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36"
    ),
    "okhttp/4.12.0",
    "Dalvik/2.1.0 (Linux; U; Android 13)",
]


@pytest.mark.parametrize("method, user_agent", HEAD_AND_MISSING_CASES)
def test_head_and_missing_user_agents_are_bots(method, user_agent):
    assert affiliate.is_bot(method, user_agent) is True


@pytest.mark.parametrize("user_agent", BOT_TOKEN_USER_AGENTS)
def test_bot_token_user_agents_are_bots(user_agent):
    assert affiliate.is_bot("GET", user_agent) is True


def test_every_bot_substring_has_a_realistic_sample():
    assert set(SUBSTRING_SAMPLES) == set(affiliate._BOT_SUBSTRINGS)


@pytest.mark.parametrize("token, user_agent", list(SUBSTRING_SAMPLES.items()))
def test_bot_substring_user_agents_are_bots(token, user_agent):
    assert token in user_agent.lower()
    assert affiliate.is_bot("GET", user_agent) is True


@pytest.mark.parametrize("user_agent", REAL_BROWSER_USER_AGENTS)
def test_real_browsers_and_mobile_clients_are_counted(user_agent):
    assert affiliate.is_bot("GET", user_agent) is False
