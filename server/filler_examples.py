"""
filler_examples.py — worked examples for each filler word
---------------------------------------------------------
When the rater judges a word, it is first shown these examples of that same
word, both as a filler and as a word that is needed. This was the largest
single accuracy gain measured (see server/eval/): a 3B model cannot apply a
general rule to "literally", but it can copy four examples of "literally".

Keys are lowercase phrases; each value is a list of (sentence, label) with the
phrase in [[brackets]]. Order matters slightly: labels alternate, starting with
FILLER. To cover a new word, add an entry here and add test sentences for it to
server/eval/filler_cases.txt. Never use the same sentence in both places.
"""

F, N = "FILLER", "NEEDED"
WORD_EXAMPLES = {
 "like": [("It was, [[like]], two in the morning when we finally wrapped.", F), ("It sounds [[like]] a much bigger room than it is.", N),
          ("She's [[like]] really good at explaining this stuff.", F), ("Hold the camera [[like]] you would hold a cup.", N),
          ("Do you [[like]] the new layout?", N), ("And then, [[like]], the whole thing just crashed.", F),
          ("Pick a simple font [[like]] Arial or Helvetica.", N), ("He was [[like]], why would you do that?", N)],
 "so": [("[[So]], yeah, that's the unboxing done.", F), ("It was late, [[so]] we packed up and left.", N),
        ("[[So]] what I did was move the desk closer to the window.", F), ("The update made it [[so]] much faster.", N),
        ("[[So]] far the reviews have been good.", N), ("It didn't work out, [[so]]. But, yeah, lesson learned.", F),
        ("Speak up [[so]] everyone at the back can hear.", N), ("I hope [[so]], anyway.", N)],
 "right": [("You take the lid off, [[right]], and there's the battery.", F), ("Turn [[right]] at the second set of lights.", N),
           ("[[Right]], okay, let's start with the basics.", F), ("Is this the [[right]] cable for the monitor?", N),
           ("[[Right]] now it's only available in the US.", N), ("People want it cheap, [[right]]? That's the whole point.", F),
           ("It broke [[right]] after the warranty ran out.", N), ("You were [[right]] about the microphone.", N)],
 "actually": [("So [[actually]], yeah, let's start from the top.", F), ("Nobody knows what [[actually]] caused the crash.", N),
              ("It's [[actually]], um, not that bad in person.", F), ("Did it [[actually]] arrive on time?", N),
              ("And [[actually]], you know, I changed my mind on that.", F), ("It looks finished, but is it [[actually]] done?", N)],
 "basically": [("[[Basically]], you just plug it in and it works.", F), ("After the drop the screen was [[basically]] useless.", N),
               ("It's, [[basically]], um, a bigger version of the old one.", F), ("So you [[basically]] just copy the folder over.", F),
               ("The bottle is [[basically]] full, there's one sip gone.", N), ("And, [[basically]], yeah, that's the whole trick.", F)],
 "literally": [("I [[literally]] have no idea what happened there.", F), ("Read the instructions [[literally]], word for word.", N),
               ("It's [[literally]] the easiest thing in the world.", F), ("The name [[literally]] translates to big river.", N),
               ("We [[literally]], like, just got back from the airport.", F), ("I didn't mean that [[literally]], it was a joke.", N)],
 "well": [("[[Well]], it's not quite that simple.", F), ("The speakers work [[well]] for the price.", N),
          ("And, [[well]], that's when things went wrong.", F), ("Bring a spare battery as [[well]].", N),
          ("It's [[well]] worth the extra money.", N), ("The village still uses the old [[well]].", N)],
 "okay": [("[[Okay]], so, where do we begin?", F), ("The picture quality is [[okay]], nothing special.", N),
          ("You press this, [[okay]], and then hold it for a second.", F), ("Is it [[okay]] to use this indoors?", N),
          ("[[Okay]], um, next question.", F), ("They said it was [[okay]] to park here.", N)],
 "just": [("I [[just]], um, I wasn't expecting that.", F), ("It arrived [[just]] yesterday.", N),
          ("It's [[just]], like, way too loud in here.", F), ("There's [[just]] one port on the back.", N),
          ("I [[just]] feel like, you know, it's missing something.", F), ("That's [[just]] the color I wanted.", N),
          ("We [[just]] got back from the store.", N)],
 "really": [("So, [[really]], the point is to keep it simple.", F), ("The fan gets [[really]] loud under load.", N),
            ("And, [[really]], um, that's all there is to it.", F), ("Do you [[really]] need the bigger one?", N),
            ("I don't [[really]] know how it works.", N), ("What [[really]] counts is the sound.", N)],
 "honestly": [("[[Honestly]], I think it's overrated.", F), ("Tell me [[honestly]] what you think of it.", N),
              ("It was, [[honestly]], kind of a letdown.", F), ("He answered every question [[honestly]].", N),
              ("And [[honestly]], um, I'd wait for the next one.", F), ("I can't [[honestly]] recommend it.", N)],
 "obviously": [("[[Obviously]], um, you'll want to charge it first.", F), ("The fake one isn't [[obviously]] different from the real one.", N),
               ("So, [[obviously]], I sent it back.", F), ("How [[obviously]] edited does it look?", N),
               ("And [[obviously]], you know, prices vary.", F)],
 "anyway": [("[[Anyway]], um, let's get back to it.", F), ("It was sold out, but I asked [[anyway]].", N),
            ("So, [[anyway]], here's the next clip.", F), ("She told him not to, and he did it [[anyway]].", N),
            ("But [[anyway]], yeah, that's the story.", F)],
 "you know": [("It's, [[you know]], not the end of the world.", F), ("Do [[you know]] where the charger is?", N),
              ("And, [[you know]], everybody starts somewhere.", F), ("Once [[you know]] the menu, it's quick.", N),
              ("It takes a while to get used to, [[you know]].", F), ("How would [[you know]] if it failed?", N),
              ("[[You know]], it's funny how that works.", F)],
 "i mean": [("[[I mean]], it works, I guess.", F), ("By cheap [[I mean]] under fifty dollars.", N),
            ("It's pricey, [[I mean]], for what it is.", F), ("You know what [[I mean]] about the noise?", N),
            ("And [[I mean]], um, why not just use your phone?", F), ("That's exactly what [[I mean]].", N)],
 "kind of": [("It's [[kind of]], um, hard to describe.", F), ("What [[kind of]] lens is that?", N),
             ("I [[kind of]] wish it had a bigger screen.", F), ("It's the [[kind of]] bag you can take anywhere.", N),
             ("The setup is [[kind of]] annoying at first.", F), ("That was [[kind of]] her to help us move.", N),
             ("Some [[kind of]] error came up on screen.", N)],
 "sort of": [("It [[sort of]], um, fades out near the edges.", F), ("What [[sort of]] music do you use?", N),
             ("I [[sort of]] forgot it was even on.", F), ("That's the [[sort of]] detail people miss.", N),
             ("It's [[sort of]] halfway between the two.", F), ("Some [[sort of]] adapter is needed.", N)],
 "you see": [("The thing is, [[you see]], it was never meant for video.", F), ("Once [[you see]] it, you can't unsee it.", N),
             ("It's, [[you see]], not really my area.", F), ("Do [[you see]] the green dot in the corner?", N),
             ("What [[you see]] here is the raw file.", N)],
 "i guess": [("It's, [[I guess]], fine for beginners.", F), ("Whenever [[I guess]] the password, it locks me out.", N),
             ("[[I guess]], um, that's everything.", F), ("If [[I guess]] wrong, we start over.", N),
             ("We could do it tomorrow, [[I guess]].", F)],
 "or whatever": [("Put it on a shelf [[or whatever]], it's up to you.", F), ("Take the red one [[or whatever]] one is left.", N),
                 ("She said it was boring [[or whatever]].", F), ("Use a phone, a tablet, [[or whatever]] device you have.", N)],
 "or something": [("It weighs like two pounds [[or something]].", F), ("Is that a feature [[or something]] they forgot to remove?", N),
                  ("Maybe the cable is loose [[or something]].", F), ("Do you want tea [[or something]] cold?", N)],
 "and stuff": [("He does reviews and tutorials [[and stuff]].", F), ("Fold the jacket [[and stuff]] it in the bag.", N),
               ("You get stickers and a manual [[and stuff]] in the box.", F), ("Take the paper [[and stuff]] it into the gap.", N)],
 "to be honest": [("[[To be honest]], I expected more.", F), ("You have [[to be honest]] with your audience.", N),
                  ("It's a bit slow, [[to be honest]].", F), ("I want this review [[to be honest]] and fair.", N),
                  ("I didn't love it, [[to be honest]], but it's fine.", F)],
 "at the end of the day": [("[[At the end of the day]], it comes down to price.", F), ("The shop closes [[at the end of the day]] on Friday.", N),
                           ("But, [[at the end of the day]], it's your call.", F), ("Hand in your badge [[at the end of the day]].", N)],
}
WORD_EXAMPLES["ok"] = WORD_EXAMPLES["okay"]
