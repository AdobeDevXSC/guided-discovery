# Managing Guided Discovery content with GitHub Copilot

For people who own the content of the assessments. You don't need to be a developer: you chat with GitHub Copilot, and it
makes the changes for you.

## Before you start

1. Ask someone with access to add your Adobe email under **Copilot access** in the admin viewer's **Settings**. Stage and
   Production each have their own list.
2. Connect Copilot to Guided Discovery. The landing page of the app has the addresses and steps under **Connect GitHub
   Copilot**.
3. Start a **new** chat and ask: *"Who am I signed in as in Guided Discovery, and do I have access?"*

**Stage** is for trying things out. **Production** is what people see. They have separate content. If you're connected to
both, say which one you mean.

## How it works

- **An assessment has one list of questions.** It can have two audiences: *self-guided* (people fill it in on their own)
  and *facilitator-led* (a workshop). A change to a question is for both.
- **Every change is saved as a draft first.** Nobody outside the access list sees it until you say that it should be
  published. Everyone on the list can change and publish everything.
- **Every published version is kept.** You can always go back to an earlier one.
- **Questions are retired, not deleted.** People no longer see a retired question, but earlier answers stay. You can bring
  it back.

## What you can ask

| You want to | Ask, for example |
|---|---|
| See what there is | "List the assessments." "Show me the CJA questions about identity." |
| Change a question | "Change the wording of the question about budget to …" "Add the answer 'Not sure'." |
| Add, move or retire questions | "Add a free text question about timing after the budget question." "Retire the last one." |
| Reuse a question | "Copy the urgency question from CJA to AEM Sites." |
| See the page before publishing | "Show me the page with my draft." |
| See what the draft changes | "What did I change?" |
| Publish or drop the draft | "Publish it." "Throw the draft away." |
| Go back | "Show the history of the CJA questions." "Go back to version 3." |
| Change the wrap-up guide | "Show me the skill for CJA self-guided." "In the skill, ask for a shorter summary." |
| Test the wrap-up guide | "Show me the template with sample text." "Make a test guide." |
| Understand the score | "How is CJA scored?" The scoring can't be changed here. |

A test guide uses made-up answers and really asks Claude, which costs money. Each person can start 5 a day, and a guide can
be opened for 24 hours. Links to previews and downloads work for 15 minutes; ask for a new one when yours has expired.

## Changing many questions in a spreadsheet

1. Ask: *"Give me the CJA questions as a spreadsheet."*
2. Edit the file in Excel, Numbers or Google Sheets, and save it as `.xlsx` or `.csv`. Leave the **key** columns as they
   are, and leave them empty for new questions and answers. The file can be up to 700 KB.
3. Ask: *"I want to import my spreadsheet."* Copilot gives you a link to upload it.
4. Copilot lists what the file would change. If a row has a problem, nothing is saved: correct the row and upload again.
5. Say yes, look at the page, and publish.

Questions that are missing from your file stay as they are, unless you ask to retire them.

## After you publish

The assessment pages of this app show the new questions within about a minute. **The pages on landing.adobe.com don't change
by themselves.** Copilot asks "Rebuild the HTML assessment now?" and gives you the page to download. Send that file to the
owner of the landing.adobe.com page.

## Creating a new assessment

This needs to be switched on for your org. Copilot tells you if it isn't there.

1. *"Create a new assessment called Adobe Target."*
2. Add questions in the chat, copy them from another assessment, or ask for the blank spreadsheet and import it.
3. Write the skill (what Claude should do with the answers) and the template (how the guide looks) together with Copilot.
   If you don't need a template, ask for the plain guide.
4. *"What is still missing?"* Copilot gives you a list.
5. Look at the page and make a test guide. Then: *"Publish the assessment."* It gets a self-guided and a facilitator-led page.

A new assessment has no score, uses the standard page and contact form, and has single choice, multiple choice and free text
questions. You can take it offline at any time (*"Take Adobe Target offline"*) and bring it back. People who already started can
still finish.

## From Stage to Production

1. Connect Copilot to both, with the same Adobe account, and have access on both lists.
2. Publish your changes on Stage.
3. Ask: *"Compare the CJA assessment on Stage with Production."*
4. Choose what to copy. It's saved as a draft on Production.
5. Look at the draft on Production, and publish it there.

## When something goes wrong

| What you see | What to do |
|---|---|
| You aren't on the access list | Ask a colleague who has access to add you in the admin viewer's Settings. |
| Copilot doesn't know about Guided Discovery, or a new ability is missing | Start a new chat. If that doesn't help, sign in again next to the server in Copilot's settings. |
| "Changed live since" | A colleague published while you had a draft open. Ask Copilot to show both and help you combine them. |
| Someone else has a draft open | There is one draft per assessment and kind of content. Agree with that person before you change or discard it. |
| You published by mistake | Ask for the history and go back to the version before. |

People's answers and contact details are never shown in Copilot. They're in the admin viewer.
